import { hostOf } from '../services/onboarding/util.js'
import { addFacilityForCustomer, promoteSiteToTeamPortfolio } from './facilities.js'
import { buildGoogleMapsSearchLink } from '../lib/googleMaps.js'
import { canonicalFullAddress, parseFormattedUsAddress } from '../utils/placeAddress.js'
import { apiPost } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'
import { clearProcessingEligibilityCache } from '../plans/processingEligibility.js'
import { notifyPortfolioChanged } from '../lib/portfolioEvents.js'

/**
 * Add a site from a discovery result card to the team portfolio.
 * Needs the company's own domain: the Google website, or one the user
 * confirmed in the popup. The Google Maps link is never used as a website.
 * `requestResearch: false` saves it without asking for research.
 * When the card has a position and a passing check, they are stored too.
 */
export async function addDiscoverySiteToPortfolio(site, { domainOverride = '', requestResearch = true } = {}) {
  const name = String(site?.name || '').trim()
  const rawAddress = String(site?.address || '').trim()
  if (!rawAddress) throw new Error('Site needs an address.')
  const addressParts = parseFormattedUsAddress(rawAddress)
  const address = canonicalFullAddress(rawAddress, addressParts)

  const domain = String(domainOverride || '').trim() || hostOf(site?.website || site?.websiteUri || '')
  if (!domain) {
    throw new Error('Enter the company website or domain to add this facility.')
  }

  const added = await addFacilityForCustomer({
    accountName: name,
    domain,
    address,
    placeId: site?.placeId || site?.place_id || null,
    googleMapUrl: site?.mapsUri || site?.maps_uri || buildGoogleMapsSearchLink(address),
    addressParts,
    requestResearch,
  })
  if (added?.facilityKey) {
    const { storeMapDetails } = await import('./discoveryMapSites.js')
    await storeMapDetails(added.facilityKey, { lat: site?.lat, lng: site?.lng, check: site?.check }).catch((err) =>
      console.warn('[discovery] could not store position or evidence', err),
    )
  }
  return added
}

/**
 * Put an existing account on the team's account list. Saving starts no
 * research: no Slack request and no account pipeline. Deep research and the
 * Request button are what start it.
 */
async function linkAccountToTeam(accountId, teamId) {
  await apiPost('/discovery-portfolio/link-account-to-team', { teamId, accountId })
  clearProcessingEligibilityCache()
  notifyPortfolioChanged()

  // Send the account to HubSpot. Quiet when HubSpot is not connected.
  import('./hubspot.js').then(({ pushAccountsToHubspot }) => pushAccountsToHubspot([accountId]))
}

async function portfolioAddedAt(teamId, siteId) {
  const at = await apiPost('/discovery-portfolio/portfolio-added-at', { teamId, siteId }).catch(() => null)
  return at || new Date().toISOString()
}

/**
 * Heart: save a map site to Facilities and its company to Accounts. No research
 * is requested, so the Facilities page shows the Request button for it.
 *
 * `site.siteId` + `site.accountId` mean it is already in `account_sites`; it is
 * linked as is. Anything else is created first, which needs a website/domain.
 */
export async function saveDiscoverySite(site, { domainOverride = '' } = {}) {
  const teamId = await getTeamId()

  if (site?.siteId && site?.accountId) {
    await linkAccountToTeam(site.accountId, teamId)
    await promoteSiteToTeamPortfolio(site.accountId, site.siteId, { siteAddress: site.address })
    return {
      accountId: site.accountId,
      siteId: site.siteId,
      savedAt: await portfolioAddedAt(teamId, site.siteId),
    }
  }

  const result = await addDiscoverySiteToPortfolio(site, { domainOverride, requestResearch: false })
  return {
    accountId: result.accountId,
    siteId: result.facilityKey,
    status: result.status,
    savedAt: await portfolioAddedAt(teamId, result.facilityKey),
  }
}

/**
 * Deep research: save (as above), then request facility research — the same
 * call as the Request button on the Facilities page, so the countdown starts.
 *
 * `started: false` means the request was sent but the plan's limit queued it.
 */
export async function deepResearchDiscoverySite(site, { domainOverride = '' } = {}) {
  const saved = await saveDiscoverySite(site, { domainOverride })
  const { runFacilityResearch } = await import('../services/facilityResearch.js')
  const run = await runFacilityResearch(saved.accountId, saved.siteId)
  return {
    ...saved,
    started: Boolean(run?.started),
    // Over the plan limit: saved and requested, waiting for a slot.
    queued: Boolean(run?.queued),
    // Research was already done (for another team): it opens now, as View.
    done: Boolean(run?.done),
    // The countdown starts at the request, not at the save.
    requestedAt: run?.requestedAt || new Date().toISOString(),
    // The countdown starts when research starts (now, when it started at once).
    startedAt: run?.startedAt || null,
  }
}

/**
 * Sites this team has saved: site_id → { savedAt, requestedAt }.
 * requestedAt is null when the site was only saved. '*' keeps this working
 * before research_requested_at exists (then it is undefined).
 */
export async function listTeamSavedSites() {
  const teamId = await getTeamId()
  const rows = (await apiPost('/discovery-portfolio/list-team-saved-sites', { teamId })) || []
  return new Map(
    rows.map((row) => [
      row.site_id,
      { savedAt: row.created_at, requestedAt: row.research_requested_at, startedAt: row.research_started_at || null },
    ]),
  )
}

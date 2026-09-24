import { hostOf } from '../services/onboarding/util.js'
import { addFacilityForCustomer } from './facilities.js'
import { buildGoogleMapsSearchLink } from '../lib/googleMaps.js'

/**
 * Add a site from a discovery result card to the team portfolio.
 * Requires a website/domain when Places did not return one.
 */
export async function addDiscoverySiteToPortfolio(site, { domainOverride = '' } = {}) {
  const name = String(site?.name || '').trim()
  const address = String(site?.address || '').trim()
  if (!name || !address) throw new Error('Site needs a name and address.')

  const domain =
    String(domainOverride || '').trim() ||
    hostOf(site?.website || site?.websiteUri || '') ||
    hostOf(site?.mapsUri || '')
  if (!domain) {
    throw new Error('Enter the company website or domain to add this facility.')
  }

  return addFacilityForCustomer({
    accountName: name,
    domain,
    address,
    placeId: site?.placeId || site?.place_id || null,
    googleMapUrl: site?.mapsUri || site?.maps_uri || buildGoogleMapsSearchLink(address),
  })
}

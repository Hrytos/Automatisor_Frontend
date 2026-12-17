import { apiJob, apiPost } from '../../lib/apiClient.js'
import { getTeamId } from '../../lib/teamId.js'

/** Sites in the map view sent with one question (the backend loads the rest of ours itself). */
const MAX_VIEW_SITES = 1000

/** The fields the backend reads to answer about a site (keeps the request small). */
function compactSite(site) {
  return {
    siteId: site.siteId || '',
    placeId: site.placeId || '',
    name: site.name,
    address: site.address,
    city: site.city || '',
    state: site.state || '',
    lat: site.lat,
    lng: site.lng,
    website: site.website || '',
    mapsUri: site.mapsUri || '',
    evidenceTags: site.evidenceTags || [],
    evidenceText: site.evidenceText || '',
    facilityTypes: site.check?.facilityTypes || site.facilityTypes || [],
    reason: site.check?.reason || site.reason || '',
  }
}

/** What a background "find more sites" search is saved as (the question it ran is not shown). */
export const FIND_MORE_LABEL = 'Find more sites'

/**
 * One Discover chat turn. The search (Google Places + web-grounded checks) and the answers
 * from our own sites run in the backend (backend/app/domain/discovery/); progress comes back
 * through the job.
 *
 * `context` is { sites, viewSites, viewPlace } from the map. Only the sites in view and the
 * place at the map centre are sent: the backend already has the map's sites.
 * `forceSearch` skips our own sites and runs the live search ("Search for new warehouses").
 */
export async function runDiscoveryTurn({
  sessionId = '',
  query,
  addressOverride = '',
  onProgress,
  context = {},
  forceSearch = false,
  // Most new sites a live search returns (default: the chat's usual few).
  limit,
  // A background "find more sites" search: saved as FIND_MORE_LABEL, not as its question.
  auto = false,
} = {}) {
  const text = String(query || '').trim()
  if (!text) throw new Error('Missing query.')
  const teamId = await getTeamId()
  const viewSites = Array.isArray(context.viewSites) ? context.viewSites.slice(0, MAX_VIEW_SITES).map(compactSite) : []
  // The backend saves one session's turns one at a time (a background "find more sites"
  // search and a follow-up can finish together).
  return apiJob(
    '/discovery/run-turn',
    {
      teamId,
      sessionId: sessionId || null,
      query: text,
      addressOverride: addressOverride || '',
      viewSites,
      viewPlace: context.viewPlace || null,
      forceSearch: Boolean(forceSearch),
      ...(limit ? { limit } : {}),
      auto: Boolean(auto),
    },
    { onProgress, intervalMs: 1500 },
  )
}

/**
 * Save a turn that did not come from a question (the map's "Find more warehouses") as a new
 * discovery session, so it is in the recent chats and follow-ups can build on it.
 */
export async function saveDiscoveryTurn({ query, result }) {
  const teamId = await getTeamId()
  return apiPost('/discovery/save-turn', { teamId, query: String(query || '').trim(), result })
}

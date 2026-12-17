/**
 * Company site search for an account the user just added.
 *
 * The search uses the domain already stored on the account and writes
 * discovered rows onto `account_sites` only (backend /company-discovery/*).
 * Nothing here links a site onto the team.
 */
import { apiJob, apiPost } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'

export async function startCompanyDiscovery(accountId) {
  const teamId = await getTeamId()
  // Three web searches plus map lookups: a minute or more, so it runs as a job.
  return apiJob('/company-discovery/start', { teamId, accountId: String(accountId || '').trim() })
}

export async function getCompanyDiscovery(accountId) {
  const teamId = await getTeamId()
  return apiPost('/company-discovery/status', { teamId, accountId })
}

/**
 * Sites for one account, with pins filled where a Google lookup can place them.
 * Returns `{ sites, unplaced }`. `sites` is in the Discover map shape.
 */
export async function prepareAccountMapSites(accountId) {
  const id = String(accountId || '').trim()
  if (!id) return { sites: [], unplaced: 0 }
  return (await apiPost('/company-discovery/account-map-sites', { accountId: id })) || { sites: [], unplaced: 0 }
}

/**
 * The one way to request research on a site. Every entry point calls this:
 * Request on Facilities and the account panel, Research on Discover, and
 * Add facility / Add account. Ask first with `confirmResearch` (it says how
 * many plan slots this uses); this module has no UI.
 *
 * The work runs in the backend (backend/app/domain/research_requests.py
 * request_site_research): it puts the site in the team's Facilities, records
 * this team's request once (that uses a plan slot, oldest first), then either
 * queues it (no slot free), pulls in research that is already done, or starts
 * research (ETA countdown). Sites that waited in the queue are started by the
 * backend's backfill when a slot opens.
 */

import { apiPost } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'
import { clearProcessingEligibilityCache } from '../plans/processingEligibility.js'
import { notifyPortfolioChanged } from '../lib/portfolioEvents.js'

export const REQUEST_RESULT = {
  RUNNING: 'running',
  QUEUED: 'queued',
  DONE: 'done',
}

/**
 * Request research for this team. Returns
 *   { status: 'running' | 'queued' | 'done', requestedAt, startedAt?, promoted, reason? }
 * `promoted` = the site was not in the team's Facilities before.
 */
export async function requestSiteResearch(accountId, siteId, { address = '' } = {}) {
  const aid = String(accountId || '').trim()
  const sid = String(siteId || '').trim()
  if (!aid || !sid) throw new Error('accountId and siteId are required')
  const teamId = await getTeamId()
  const result = await apiPost('/research/request-site-research', { teamId, accountId: aid, siteId: sid, address })
  clearProcessingEligibilityCache()
  notifyPortfolioChanged()
  return result
}

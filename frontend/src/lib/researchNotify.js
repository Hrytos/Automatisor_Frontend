import { apiPost } from './apiClient.js'
import { getTeamId } from './teamId.js'
import { triggerResearchRun } from './researchTrigger.js'

/**
 * Tell the research channel (Slack + Asana) about a new account or site, and start the
 * sources run in parallel. Failures are logged and never block the add or the Request click.
 */
export async function notifyResearchRequest({ accountId, siteId = null } = {}) {
  const id = String(accountId || '').trim()
  if (!id) return null
  try {
    const teamId = await getTeamId()
    const body = { teamId, accountId: id, siteId: siteId ? String(siteId) : null }
    void triggerResearchRun(body)
    return await apiPost('/research/notify-request', body)
  } catch (err) {
    console.warn('[research-notify] Slack notification failed', err)
    return null
  }
}

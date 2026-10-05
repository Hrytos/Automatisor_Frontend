import { invokeAuthedFunction } from './invokeAuthedFunction.js'
import { getTeamId } from './teamId.js'

/**
 * Tell the research channel about a new account or site.
 * Failures are logged and never block the add or the Request click.
 * Asana will be invoked from the same edge function, beside Slack.
 */
export async function notifyResearchRequest({ accountId, siteId = null } = {}) {
  const id = String(accountId || '').trim()
  if (!id) return null
  try {
    const teamId = await getTeamId()
    return await invokeAuthedFunction(
      'notify-research-request',
      { teamId, accountId: id, siteId: siteId ? String(siteId) : null },
      { optional: true },
    )
  } catch (err) {
    console.warn('[research-notify] Slack notification failed', err)
    return null
  }
}

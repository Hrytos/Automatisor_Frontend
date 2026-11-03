import { apiPost } from './apiClient.js'

/**
 * Ask the backend to start a sources run (AWS Batch).
 * Failures are logged and never block the add or the Request click.
 */
export async function triggerResearchRun({ teamId, accountId, siteId = null }) {
  if (!teamId || !accountId) return null
  try {
    return await apiPost('/research/trigger-run', { teamId, accountId, siteId })
  } catch (err) {
    console.warn('[research-trigger] Run not started', err?.message || err)
    return null
  }
}

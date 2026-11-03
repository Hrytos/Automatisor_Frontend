import { apiJob } from '../../lib/apiClient.js'
import { getTeamId } from '../../lib/teamId.js'

/**
 * One Discover chat turn. The search (Google Places + web-grounded checks) runs in the
 * backend (backend/app/domain/discovery/); progress comes back through the job.
 */
export async function runDiscoveryTurn({ sessionId = '', query, addressOverride = '', onProgress } = {}) {
  const text = String(query || '').trim()
  if (!text) throw new Error('Missing query.')
  const teamId = await getTeamId()
  return apiJob(
    '/discovery/run-turn',
    { teamId, sessionId: sessionId || null, query: text, addressOverride: addressOverride || '' },
    { onProgress, intervalMs: 1500 },
  )
}

import { apiPost } from './apiClient.js'
import { getTeamId } from './teamId.js'

/** Whether the signed-in user belongs to the active workspace team (not when impersonating another org). */
export async function isActiveWorkspaceMember() {
  const teamId = await getTeamId()
  if (!teamId) return false
  return Boolean(await apiPost('/team/is-member', { teamId }))
}

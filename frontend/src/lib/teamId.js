import { apiPost } from './apiClient.js'
import { getCurrentAbmUser } from './abmUser.js'
import { isSuperAdmin } from './superAdmin.js'
import { getSelectedWorkspace } from './workspaceContext.js'

let cachedTeamId = null

/**
 * Active ABM workspace team for the signed-in user.
 * Resolves via automatisor_team_member.user_id (admin membership preferred).
 * Super admins: uses org picker selection from sessionStorage when set.
 *
 * Dev-only override: VITE_ABM_TEAM_ID (omit in production — each user gets their own team).
 * Cached for the page session.
 */
export async function getTeamId() {
  if (cachedTeamId) return cachedTeamId

  const envTeam = String(import.meta.env.VITE_ABM_TEAM_ID || '').trim()
  if (envTeam) {
    cachedTeamId = envTeam
    return cachedTeamId
  }

  const user = await getCurrentAbmUser()
  const workspace = isSuperAdmin(user?.user_id) ? getSelectedWorkspace() : null
  cachedTeamId = await apiPost('/users/resolve-team-id', {
    selectedTeamId: workspace?.teamId || null,
  })
  return cachedTeamId
}

/** Clear cached team (e.g. after logout or switching teams). */
export function clearTeamIdCache() {
  cachedTeamId = null
}

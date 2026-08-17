import { supabase } from './supabaseClient.js'
import { getCurrentAbmUser } from './abmUser.js'

let cachedTeamId = null

/**
 * Active ABM workspace team for the signed-in user.
 * Resolves via automatisor_team_member.user_id (admin membership preferred).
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

  const { data, error } = await supabase
    .from('automatisor_team_member')
    .select('team_id, role')
    .eq('user_id', user.user_id)
    .order('created_at', { ascending: true })

  if (error) {
    throw new Error(`Failed to resolve team_id: ${error.message}`)
  }
  if (!data?.length) {
    throw new Error(
      `No team membership for user ${user.email}. Ensure automatisor_team_member has a row with this user_id.`,
    )
  }

  const admin = data.find((row) => row.role === 'admin')
  cachedTeamId = (admin || data[0]).team_id
  return cachedTeamId
}

/** Clear cached team (e.g. after logout or switching teams). */
export function clearTeamIdCache() {
  cachedTeamId = null
}

import { supabase } from './supabaseClient.js'
import { getCustomerId } from './customerId.js'

let cachedTeamId = null

/**
 * Active ABM workspace team for the current customer.
 * Resolves the customer's admin team (fallback: first membership).
 * Cached for the page session.
 */
export async function getTeamId(customerId = getCustomerId()) {
  if (cachedTeamId) return cachedTeamId

  const envTeam = String(import.meta.env.VITE_ABM_TEAM_ID || '').trim()
  if (envTeam) {
    cachedTeamId = envTeam
    return cachedTeamId
  }

  const { data, error } = await supabase
    .from('automatisor_team_member')
    .select('team_id, role')
    .eq('customer_id', customerId)
    .order('created_at', { ascending: true })

  if (error) {
    throw new Error(`Failed to resolve team_id: ${error.message}`)
  }
  if (!data?.length) {
    throw new Error(
      'No team membership for this customer. Run migrate_automatisor_team.sql and ensure a default team exists.',
    )
  }

  const admin = data.find((row) => row.role === 'admin')
  cachedTeamId = (admin || data[0]).team_id
  return cachedTeamId
}

/** Clear cached team (e.g. after switching teams — future). */
export function clearTeamIdCache() {
  cachedTeamId = null
}

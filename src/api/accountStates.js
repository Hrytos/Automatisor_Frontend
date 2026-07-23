import { supabase } from '../lib/supabaseClient.js'

const TABLE = 'ABM_poc'

/**
 * Fetch the canned column content for an account's current stage.
 * Returns the matching entry from the account's `states` array
 * (same lookup the old accountStates.js mock did, just via a query).
 */
export async function getActiveState(accountId, activeStateName) {
  const { data, error } = await supabase.from(TABLE).select('states').eq('id', accountId).single()
  if (error) throw error
  const states = data.states ?? []
  const match = states.find((s) => s.name === activeStateName)
  return match ?? states[0] ?? null
}

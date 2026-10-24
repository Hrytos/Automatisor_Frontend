import { supabase } from './supabaseClient.js'
import { getTeamId } from './teamId.js'

/** Load setup-wizard completion for the active (or given) team. */
export async function fetchTeamOnboardingComplete(teamId) {
  const tid = String(teamId || (await getTeamId())).trim()
  if (!tid) throw new Error('No active team for onboarding state.')

  const { data, error } = await supabase
    .from('automatisor_team')
    .select('onboarding_complete')
    .eq('team_id', tid)
    .maybeSingle()

  if (error) {
    if (/onboarding_complete|column/i.test(error.message)) {
      return null
    }
    throw new Error(`Failed to load team onboarding state: ${error.message}`)
  }
  if (!data) throw new Error('Team not found.')
  return Boolean(data.onboarding_complete)
}

/** Mark the setup wizard complete for this team (RLS-safe RPC when deployed). */
export async function markTeamOnboardingComplete(teamId) {
  const tid = String(teamId || (await getTeamId())).trim()
  if (!tid) throw new Error('No active team to complete onboarding.')

  const { error: rpcError } = await supabase.rpc('complete_team_onboarding', {
    p_team_id: tid,
  })
  if (!rpcError) return

  if (!/Could not find the function|schema cache/i.test(rpcError.message)) {
    throw new Error(`Failed to complete team onboarding: ${rpcError.message}`)
  }

  const { error } = await supabase
    .from('automatisor_team')
    .update({ onboarding_complete: true })
    .eq('team_id', tid)
  if (error) throw new Error(`Failed to complete team onboarding: ${error.message}`)
}

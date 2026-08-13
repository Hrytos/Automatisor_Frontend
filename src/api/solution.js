import { supabase } from '../lib/supabaseClient.js'
import { getTeamId } from '../lib/teamId.js'

/**
 * Seller product/solution on the active team (not per target account).
 * accountId kept for call-site compatibility; ignored.
 */
export async function getSolution(_accountId) {
  const teamId = await getTeamId()
  const { data, error } = await supabase
    .from('automatisor_team')
    .select('solution')
    .eq('team_id', teamId)
    .single()
  if (error) throw new Error(`Failed to load solution: ${error.message}`)
  return (data?.solution ?? '').trim()
}

export async function updateSolution(solution) {
  const teamId = await getTeamId()
  const { error } = await supabase
    .from('automatisor_team')
    .update({ solution: String(solution || '').trim(), updated_at: new Date().toISOString() })
    .eq('team_id', teamId)
  if (error) throw new Error(`Failed to update solution: ${error.message}`)
}

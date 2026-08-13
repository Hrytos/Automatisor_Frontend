import { supabase } from '../lib/supabaseClient.js'
import { getTeamId } from '../lib/teamId.js'

/**
 * Team workspace notes (not per target account).
 * accountId args kept for NotesPanel call-site compatibility; ignored.
 */
export async function getAccountNote(_accountId) {
  const teamId = await getTeamId()
  const { data, error } = await supabase.from('automatisor_team').select('note').eq('team_id', teamId).single()
  if (error) throw error
  return data.note ?? ''
}

export async function updateAccountNote(_accountId, note) {
  const teamId = await getTeamId()
  const { error } = await supabase
    .from('automatisor_team')
    .update({ note, updated_at: new Date().toISOString() })
    .eq('team_id', teamId)
  if (error) throw error
}

export async function listComments(_accountId) {
  const teamId = await getTeamId()
  const { data, error } = await supabase
    .from('automatisor_team')
    .select('note_comments')
    .eq('team_id', teamId)
    .single()
  if (error) throw error
  return data.note_comments ?? []
}

export async function addComment(_accountId, author, text) {
  const teamId = await getTeamId()
  const { data, error } = await supabase
    .from('automatisor_team')
    .select('note_comments')
    .eq('team_id', teamId)
    .single()
  if (error) throw error
  const newComment = { key: `${Date.now()}`, author, text, timestamp: new Date().toISOString() }
  const updatedComments = [...(data.note_comments ?? []), newComment]
  const { error: updateError } = await supabase
    .from('automatisor_team')
    .update({ note_comments: updatedComments, updated_at: new Date().toISOString() })
    .eq('team_id', teamId)
  if (updateError) throw updateError
  return newComment
}

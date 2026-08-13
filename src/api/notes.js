import { supabase } from '../lib/supabaseClient.js'
import { getTeamId } from '../lib/teamId.js'

function asComments(raw) {
  return Array.isArray(raw) ? raw : []
}

/**
 * Workspace notes live on automatisor_team.note / note_comments.
 * accountId is kept for NotesPanel call-site compatibility and ignored.
 */
export async function getAccountNote(_accountId) {
  const teamId = await getTeamId()
  const { data, error } = await supabase
    .from('automatisor_team')
    .select('note')
    .eq('team_id', teamId)
    .single()
  if (error) throw new Error(`Failed to load note: ${error.message}`)
  return data?.note || ''
}

export async function updateAccountNote(_accountId, note) {
  const teamId = await getTeamId()
  const { error } = await supabase
    .from('automatisor_team')
    .update({ note: String(note || ''), updated_at: new Date().toISOString() })
    .eq('team_id', teamId)
  if (error) throw new Error(`Failed to save note: ${error.message}`)
}

export async function listComments(_accountId) {
  const teamId = await getTeamId()
  const { data, error } = await supabase
    .from('automatisor_team')
    .select('note_comments')
    .eq('team_id', teamId)
    .single()
  if (error) throw new Error(`Failed to load comments: ${error.message}`)
  return asComments(data?.note_comments)
}

export async function addComment(_accountId, author, text) {
  const teamId = await getTeamId()
  const { data, error } = await supabase
    .from('automatisor_team')
    .select('note_comments')
    .eq('team_id', teamId)
    .single()
  if (error) throw new Error(`Failed to load comments: ${error.message}`)

  const comment = {
    key: `${Date.now()}`,
    author: author || 'You',
    text,
    timestamp: new Date().toISOString(),
  }
  const next = [...asComments(data?.note_comments), comment]
  const { error: updateError } = await supabase
    .from('automatisor_team')
    .update({ note_comments: next, updated_at: new Date().toISOString() })
    .eq('team_id', teamId)
  if (updateError) throw new Error(`Failed to add comment: ${updateError.message}`)
  return comment
}

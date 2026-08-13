import { supabase } from '../lib/supabaseClient.js'
import { getTeamId } from '../lib/teamId.js'

<<<<<<< HEAD
const TABLE = 'ABM_poc'

export async function listNotes(accountId) {
  const { data, error } = await supabase.from(TABLE).select('notes').eq('id', accountId).single()
=======
/**
 * Team workspace notes (not per target account).
 * accountId args kept for NotesPanel call-site compatibility; ignored.
 */
export async function getAccountNote(_accountId) {
  const teamId = await getTeamId()
  const { data, error } = await supabase.from('automatisor_team').select('note').eq('team_id', teamId).single()
>>>>>>> 8293ed388aea797d244d886f418ee6f81874c890
  if (error) throw error
  return data.notes ?? []
}

<<<<<<< HEAD
async function persistNotes(accountId, notes) {
  const { error } = await supabase.from(TABLE).update({ notes }).eq('id', accountId)
  if (error) throw error
}

export async function createNote(accountId, { title, text }) {
  const notes = await listNotes(accountId)
  const newNote = {
    key: `${Date.now()}`,
    title: title || 'Untitled note',
    date: new Date().toISOString(),
    text: text || '',
  }
  await persistNotes(accountId, [newNote, ...notes])
  return newNote
}

export async function updateNote(accountId, noteKey, patch) {
  const notes = await listNotes(accountId)
  const updated = notes.map((n) => (n.key === noteKey ? { ...n, ...patch } : n))
  await persistNotes(accountId, updated)
}

export async function deleteNote(accountId, noteKey) {
  const notes = await listNotes(accountId)
  await persistNotes(
    accountId,
    notes.filter((n) => n.key !== noteKey),
  )
=======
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
>>>>>>> 8293ed388aea797d244d886f418ee6f81874c890
}

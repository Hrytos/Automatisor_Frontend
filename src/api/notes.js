import { supabase } from '../lib/supabaseClient.js'
import { getTeamId } from '../lib/teamId.js'

function asNotes(raw) {
  if (Array.isArray(raw)) return raw
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }
  return []
}

async function loadTeamNotes() {
  const teamId = await getTeamId()
  const { data, error } = await supabase
    .from('automatisor_team')
    .select('note')
    .eq('team_id', teamId)
    .single()
  if (error) throw new Error(`Failed to load notes: ${error.message}`)
  return { teamId, notes: asNotes(data?.note) }
}

async function persistNotes(teamId, notes) {
  const { error } = await supabase
    .from('automatisor_team')
    .update({ note: notes, updated_at: new Date().toISOString() })
    .eq('team_id', teamId)
  if (error) throw error
}

/**
 * Per-account notes on automatisor_team.note (jsonb array).
 * accountId is the platform accounts.account_id.
 */
export async function listNotes(accountId) {
  if (!accountId) return []
  const { notes } = await loadTeamNotes()
  return notes.filter((n) => n.accountId === accountId)
}

export async function createNote(accountId, { title, text } = {}) {
  const { teamId, notes } = await loadTeamNotes()
  const newNote = {
    key: `${Date.now()}`,
    accountId,
    title: title || 'Untitled note',
    date: new Date().toISOString(),
    text: text || '',
  }
  await persistNotes(teamId, [newNote, ...notes])
  return newNote
}

export async function updateNote(accountId, noteKey, patch) {
  const { teamId, notes } = await loadTeamNotes()
  await persistNotes(
    teamId,
    notes.map((n) =>
      n.key === noteKey && n.accountId === accountId ? { ...n, ...patch } : n,
    ),
  )
}

export async function deleteNote(accountId, noteKey) {
  const { teamId, notes } = await loadTeamNotes()
  await persistNotes(
    teamId,
    notes.filter((n) => !(n.key === noteKey && n.accountId === accountId)),
  )
}

/** Legacy single-note helpers (first matching note text). */
export async function getAccountNote(_accountId) {
  const { notes } = await loadTeamNotes()
  return notes[0]?.text || ''
}

export async function updateAccountNote(_accountId, noteText) {
  const { teamId, notes } = await loadTeamNotes()
  const next =
    notes.length > 0
      ? notes.map((n, i) => (i === 0 ? { ...n, text: String(noteText || '') } : n))
      : [
          {
            key: `${Date.now()}`,
            accountId: _accountId || null,
            title: 'Note',
            date: new Date().toISOString(),
            text: String(noteText || ''),
          },
        ]
  await persistNotes(teamId, next)
}

function asComments(raw) {
  return Array.isArray(raw) ? raw : []
}

async function loadTeamComments() {
  const teamId = await getTeamId()
  const { data, error } = await supabase
    .from('automatisor_team')
    .select('note_comments')
    .eq('team_id', teamId)
    .single()
  if (error) throw new Error(`Failed to load comments: ${error.message}`)
  return { teamId, comments: asComments(data?.note_comments) }
}

export async function listComments(_accountId) {
  const { comments } = await loadTeamComments()
  return comments
}

export async function addComment(_accountId, author, text) {
  const { teamId, comments } = await loadTeamComments()
  const comment = {
    key: `${Date.now()}`,
    author: author || 'You',
    text,
    timestamp: new Date().toISOString(),
  }
  const { error } = await supabase
    .from('automatisor_team')
    .update({ note_comments: [...comments, comment], updated_at: new Date().toISOString() })
    .eq('team_id', teamId)
  if (error) throw new Error(`Failed to add comment: ${error.message}`)
  return comment
}

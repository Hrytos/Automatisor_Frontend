import { supabase } from '../lib/supabaseClient.js'

const TABLE = 'ABM_poc'

export async function listNotes(accountId) {
  const { data, error } = await supabase.from(TABLE).select('notes').eq('id', accountId).single()
  if (error) throw error
  return data.notes ?? []
}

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
}

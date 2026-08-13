import { supabase } from '../lib/supabaseClient.js'

function asNotes(raw) {
  return Array.isArray(raw) ? raw : []
}

/**
 * Per-account notes stored on accounts.metadata.notes.
 * accountId is the platform accounts.account_id.
 */
export async function listNotes(accountId) {
  if (!accountId) return []
  const { data, error } = await supabase
    .from('accounts')
    .select('metadata')
    .eq('account_id', accountId)
    .maybeSingle()
  if (error) throw error
  return asNotes(data?.metadata?.notes)
}

async function persistNotes(accountId, notes) {
  const { data, error: loadError } = await supabase
    .from('accounts')
    .select('metadata')
    .eq('account_id', accountId)
    .maybeSingle()
  if (loadError) throw loadError
  const existing = data?.metadata && typeof data.metadata === 'object' ? data.metadata : {}
  const { error } = await supabase
    .from('accounts')
    .update({ metadata: { ...existing, notes } })
    .eq('account_id', accountId)
  if (error) throw error
}

export async function createNote(accountId, { title, text } = {}) {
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
  await persistNotes(
    accountId,
    notes.map((n) => (n.key === noteKey ? { ...n, ...patch } : n)),
  )
}

export async function deleteNote(accountId, noteKey) {
  const notes = await listNotes(accountId)
  await persistNotes(
    accountId,
    notes.filter((n) => n.key !== noteKey),
  )
}

import { supabase } from '../lib/supabaseClient.js'

const TABLE = 'ABM_poc'

export async function getAccountNote(accountId) {
  const { data, error } = await supabase.from(TABLE).select('note').eq('id', accountId).single()
  if (error) throw error
  return data.note ?? ''
}

export async function updateAccountNote(accountId, note) {
  const { error } = await supabase.from(TABLE).update({ note }).eq('id', accountId)
  if (error) throw error
}

export async function listComments(accountId) {
  const { data, error } = await supabase.from(TABLE).select('note_comments').eq('id', accountId).single()
  if (error) throw error
  return data.note_comments ?? []
}

export async function addComment(accountId, author, text) {
  const { data, error } = await supabase.from(TABLE).select('note_comments').eq('id', accountId).single()
  if (error) throw error
  const newComment = { key: `${Date.now()}`, author, text, timestamp: new Date().toISOString() }
  const updatedComments = [...(data.note_comments ?? []), newComment]
  const { error: updateError } = await supabase
    .from(TABLE)
    .update({ note_comments: updatedComments })
    .eq('id', accountId)
  if (updateError) throw updateError
  return newComment
}

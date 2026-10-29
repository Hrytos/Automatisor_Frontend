import { supabase } from '../lib/supabaseClient.js'
import { isSuperAdmin } from '../lib/superAdmin.js'

/**
 * Teammates (same team as the chat, excluding you) to pick from when sharing a chat.
 * Returns [{ userId, name, email }]. An empty list is fine: people can still type an email.
 */
export async function listChatShareCandidates(sessionId) {
  if (!sessionId) return []
  const { data, error } = await supabase.rpc('list_chat_share_candidates', { p_session_id: sessionId })
  if (error) {
    // Dialog still works without the list (typed emails), so do not block it.
    console.warn('[teamMembers] could not load teammates:', error.message)
    return []
  }
  return (data || [])
    .filter((row) => row?.email && !isSuperAdmin(row.user_id))
    .map((row) => ({
      userId: row.user_id,
      name: String(row.full_name || '').trim(),
      email: String(row.email).trim().toLowerCase(),
    }))
}

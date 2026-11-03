import { apiPost } from '../lib/apiClient.js'

/**
 * Teammates (same team as the chat, excluding you) to pick from when sharing a chat.
 * Returns [{ userId, name, email }]. An empty list is fine: people can still type an email.
 */
export async function listChatShareCandidates(sessionId) {
  if (!sessionId) return []
  try {
    return (await apiPost('/chat-share/list-candidates', { sessionId })) || []
  } catch (err) {
    // Dialog still works without the list (typed emails), so do not block it.
    console.warn('[teamMembers] could not load teammates:', err.message)
    return []
  }
}

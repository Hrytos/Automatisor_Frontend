import { apiPost } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'

/**
 * Per-account notes on automatisor_team.note (jsonb array).
 * accountId is the platform accounts.account_id.
 */
export async function listNotes(accountId) {
  if (!accountId) return []
  const teamId = await getTeamId()
  return (await apiPost('/notes/list-notes', { teamId, accountId })) || []
}

export async function createNote(accountId, { title, text } = {}) {
  const teamId = await getTeamId()
  return apiPost('/notes/create-note', { teamId, accountId, title, text })
}

export async function updateNote(accountId, noteKey, patch) {
  const teamId = await getTeamId()
  await apiPost('/notes/update-note', { teamId, accountId, noteKey, patch })
}

export async function deleteNote(accountId, noteKey) {
  const teamId = await getTeamId()
  await apiPost('/notes/delete-note', { teamId, accountId, noteKey })
}

export async function deleteAccountNotes(accountId) {
  if (!accountId) return
  const teamId = await getTeamId()
  await apiPost('/notes/delete-account-notes', { teamId, accountId })
}

import { apiPost } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'

/** Campaign (project) ids that have at least one reply. Used for the campaign list label. */
export async function listProjectIdsWithReplies() {
  const teamId = await getTeamId()
  const ids = (await apiPost('/conversations/project-ids-with-replies', { teamId })) || []
  return new Set(ids.map(String))
}

/** True when this campaign has at least one reply. */
export async function projectHasReplies(projectId, accountId = null) {
  if (!projectId) return false
  const teamId = await getTeamId()
  return Boolean(await apiPost('/conversations/project-has-replies', { teamId, projectId, accountId }))
}

/** Every campaign conversation for the team, newest activity first. One row per recipient. */
export async function listTeamConversations({ inbox = 'active' } = {}) {
  const teamId = await getTeamId()
  return (await apiPost('/conversations/list-team', { teamId, inbox })) || []
}

export async function archiveConversation(conversationId) {
  const teamId = await getTeamId()
  return apiPost('/conversations/archive', { teamId, conversationId })
}

export async function unarchiveConversation(conversationId) {
  const teamId = await getTeamId()
  return apiPost('/conversations/unarchive', { teamId, conversationId })
}

/** One HubSpot-only thread: a person with logged HubSpot mail and no campaign enrollment. */
export async function getHubspotThread(threadId) {
  const teamId = await getTeamId()
  return apiPost('/conversations/get-hubspot-thread', { teamId, threadId })
}

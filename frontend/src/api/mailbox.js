import { apiPost } from '../lib/apiClient.js'
import { isActiveWorkspaceMember } from '../lib/teamMembership.js'
import { getTeamId } from '../lib/teamId.js'

export async function getMailboxStatus() {
  if (!(await isActiveWorkspaceMember())) return null
  const data = await apiPost('/mailbox/status', { teamId: await getTeamId() })
  return data?.mailbox || null
}

export async function startMailboxConnect(provider) {
  if (!(await isActiveWorkspaceMember())) {
    throw new Error('Switch to your own workspace in Settings to connect a mailbox.')
  }
  const teamId = await getTeamId()
  return apiPost('/mailbox/start', { teamId, provider, returnUrl: window.location.origin })
}

export async function disconnectMailbox() {
  if (!(await isActiveWorkspaceMember())) {
    throw new Error('Switch to your own workspace in Settings to manage the mailbox.')
  }
  return apiPost('/mailbox/disconnect', {})
}

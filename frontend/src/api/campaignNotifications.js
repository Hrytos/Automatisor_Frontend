import { apiPost } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'

/** Sequence ready — notify all team members (bell inbox). */
export async function notifyCampaignCreatedTeam({ projectId, accountId, accountName = '' }) {
  const teamId = await getTeamId()
  return apiPost('/campaign-notify/created', { teamId, projectId, accountId, accountName })
}

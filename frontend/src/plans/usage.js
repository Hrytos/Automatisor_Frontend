import { apiPost } from '../lib/apiClient.js'

/** Billable portfolio usage — seed demo IDs from config are excluded. */
export async function getTeamPlanUsage(teamId, { solutionRaw } = {}) {
  return apiPost('/plans/get-team-plan-usage', { teamId, solutionRaw })
}

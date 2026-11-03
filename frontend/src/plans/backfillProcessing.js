import { apiJob } from '../lib/apiClient.js'
import { fetchFacilitiesDirectory, startDirectoryBackgroundJobs } from '../services/facilityResearch.js'
import { getTeamId } from '../lib/teamId.js'

/**
 * After plan upgrade (or login), kick pipelines for FIFO-eligible rows that were queued.
 * The backend runs the account and site pipelines; the directory passes (fitment, ICP)
 * start from here as before.
 */
export async function backfillQueuedPortfolioProcessing(teamId) {
  const tid = teamId || (await getTeamId())
  const result = await apiJob('/research/backfill-queued', { teamId: tid })
  if (!result?.skipped) {
    try {
      startDirectoryBackgroundJobs(await fetchFacilitiesDirectory())
    } catch (err) {
      console.warn('[plans] Directory jobs after backfill failed', err)
    }
  }
  return result
}

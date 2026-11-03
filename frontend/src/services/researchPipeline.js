import { apiJob } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'

/**
 * Research pipelines (signals, insights, Solution Fit, ICP matching) run in the backend
 * (backend/app/domain/research_pipeline.py). These wrappers keep the old call sites:
 * each one starts a backend job and resolves when it finishes.
 */

const ROW_FIELDS = [
  'accountId',
  'siteId',
  'facilityKey',
  'address',
  'planQueued',
  'researchReady',
  'signalsReady',
  'icpScoredAt',
  'icpProcessing',
  'preAssessmentStatus',
  'storedPreAssessmentStatus',
  'fitment',
  'solutionFitScore',
]

/** Only the fields the backend's directory passes read. */
function slimRows(rows) {
  return (rows || []).map((row) => Object.fromEntries(ROW_FIELDS.map((key) => [key, row?.[key] ?? null])))
}

async function runDirectoryJobs(rows, jobs) {
  const teamId = await getTeamId()
  return apiJob('/research/run-directory-jobs', { teamId, rows: slimRows(rows), jobs })
}

export function shouldDeferIcpRetry(skipped) {
  return skipped === 'waiting_for_research' || skipped === 'no_segments'
}

/** Backfill ICP matching for research-ready sites that never got an ICP pass. */
export async function processPendingIcpSiteMatches(rows) {
  await runDirectoryJobs(rows, ['icp'])
}

/** Account pipeline: account signals + insights once account context exists. */
export async function processAccountPipeline(accountId, { force = false } = {}) {
  if (!accountId) return { status: 'invalid' }
  const teamId = await getTeamId()
  return apiJob('/research/run-account-pipeline', { teamId, accountId, force })
}

/** Site pipeline: site signals, Solution Fit, mark done, ICP. */
export async function processSitePipeline(accountId, siteId, { address, force = false, skipIcp = false } = {}) {
  if (!accountId || !siteId) return { status: 'invalid' }
  const teamId = await getTeamId()
  return apiJob('/research/run-site-pipeline', {
    teamId,
    accountId,
    siteId: String(siteId),
    address: address || null,
    force,
    skipIcp,
  })
}

export async function processPendingAccountPipelines(accountIds) {
  const ids = [...new Set((accountIds || []).filter(Boolean))]
  if (!ids.length) return
  const teamId = await getTeamId()
  await apiJob('/research/run-pending-accounts', { teamId, accountIds: ids })
}

/** Scan team portfolio for accounts needing account signal extraction. */
export async function processAllPendingAccountPipelines(teamId) {
  const tid = teamId || (await getTeamId())
  await apiJob('/research/run-pending-accounts', { teamId: tid })
}

/** Done rows that are still incomplete go back to running so the site pipeline can backfill. */
export async function reconcileIncompleteDoneSites(rows) {
  await runDirectoryJobs(rows, ['reconcile'])
}

/** Run the site pipeline for running directory rows (poll hook). */
export async function processRunningSitePipelines(rows) {
  await runDirectoryJobs(rows, ['running'])
}

/** Backfill Solution Fit for research-ready sites marked done without a verdict. */
export async function processPendingFitmentSites(rows) {
  await runDirectoryJobs(rows, ['fitment'])
}

/** Every directory pass in one backend job (reconcile, running, fitment, icp). */
export async function processDirectoryRows(rows) {
  await runDirectoryJobs(rows, ['reconcile', 'running', 'fitment', 'icp'])
}

/** Re-extract account + site signals for team portfolio (force overwrite). */
export async function regenerateAllTeamSignals(teamId, { accountIds } = {}) {
  const tid = teamId || (await getTeamId())
  return apiJob('/research/regenerate-signals', { teamId: tid, accountIds: accountIds || null })
}

/**
 * After solution change: re-extract account + site signals and re-classify fitment.
 * ICP segment scoring is skipped — ICP criteria are independent of the solution.
 */
export async function regenerateTeamPortfolioAfterSolutionChange(teamId, { onProgress } = {}) {
  const tid = teamId || (await getTeamId())
  return apiJob('/research/regenerate-after-solution-change', { teamId: tid }, { onProgress })
}

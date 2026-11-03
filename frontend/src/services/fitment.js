import { apiJob } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'

/** Solution Fit scoring runs in the backend (backend/app/domain/fitment.py). */
const VALID_VERDICTS = new Set(['Yes', 'No', 'Maybe'])

export function hasFitmentVerdict(fitment) {
  return VALID_VERDICTS.has(fitment)
}

/** Classify facilities with a completed pipeline that still lack a scored verdict. */
export async function runFitmentForAccount(accountId) {
  if (!accountId) return
  const teamId = await getTeamId()
  await apiJob('/research/run-fitment-for-account', { teamId, accountId })
}

/** Classify research-ready directory rows that still lack a verdict. */
export async function runFitmentForDirectoryRows(rows) {
  const teamId = await getTeamId()
  const slim = (rows || []).map((r) => ({
    accountId: r.accountId,
    researchReady: !!r.researchReady,
    fitment: r.fitment ?? null,
    solutionFitScore: r.solutionFitScore ?? null,
  }))
  await apiJob('/research/run-directory-jobs', { teamId, rows: slim, jobs: ['fitmentRows'] })
}

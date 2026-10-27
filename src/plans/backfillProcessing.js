import { fetchFacilitiesDirectory, startDirectoryBackgroundJobs } from '../services/facilityResearch.js'
import {
  getTeamAccountResearch,
  hasAccountInsights,
  hasAccountSignals,
  needsAccountSignalExtraction,
} from '../api/teamResearch.js'
import { getTeamId } from '../lib/teamId.js'
import { isOpenAiPaused } from '../lib/openAiRateLimit.js'
import { mapWithConcurrency } from '../lib/mapWithConcurrency.js'
import { processAccountPipeline, processSitePipeline } from '../services/researchPipeline.js'
import {
  isAccountEligibleForProcessing,
  isFacilityProcessingEligible,
  loadProcessingEligibility,
} from './processingEligibility.js'
import { loadTeamPortfolioLinks } from './portfolioLinks.js'
import { getTeamPlanContext } from './resolveTeamPlan.js'

const backfillInFlightByTeam = new Map()

/**
 * After plan upgrade (or login), kick pipelines for FIFO-eligible rows that were queued.
 */
export async function backfillQueuedPortfolioProcessing(teamId) {
  if (isOpenAiPaused()) {
    return { skipped: 'rate_limited' }
  }

  const tid = teamId || (await getTeamId())
  const inFlight = backfillInFlightByTeam.get(tid)
  if (inFlight) return inFlight
  const run = (async () => {
    const plan = await getTeamPlanContext(tid)
    const eligibility = await loadProcessingEligibility({ teamId: tid, planContext: plan, refresh: true })
    const links = await loadTeamPortfolioLinks(tid)

    if (!eligibility.applyLimits) {
      return { skipped: 'limits_not_applied' }
    }

    const pendingAccounts = []
    for (const row of links.accounts) {
      if (!isAccountEligibleForProcessing(row.accountId, eligibility)) continue
      const accountRow = await getTeamAccountResearch(row.accountId, tid)
      if (needsAccountSignalExtraction(accountRow) || !(hasAccountSignals(accountRow) && hasAccountInsights(accountRow))) {
        pendingAccounts.push(row.accountId)
      }
    }

    await mapWithConcurrency(pendingAccounts, 1, (accountId) =>
      processAccountPipeline(accountId).catch((err) => {
        if (err?.status === 429) return { status: 'rate_limited' }
        console.error('[plans] Backfill account pipeline failed', accountId, err)
      }),
    )

    const rows = await fetchFacilitiesDirectory()
    const pendingSites = (rows || []).filter((row) => {
      if (row.planQueued) return false
      const siteId = String(row.siteId || row.facilityKey || '')
      if (!siteId) return false
      if (eligibility.applyLimits && !isFacilityProcessingEligible(row.accountId, siteId, eligibility)) {
        return false
      }
      const status = row.storedPreAssessmentStatus || row.preAssessmentStatus || ''
      return status !== 'done' && status !== 'running'
    })

    await mapWithConcurrency(pendingSites, 1, (row) =>
      processSitePipeline(row.accountId, row.siteId || row.facilityKey, {
        address: row.address,
      }).catch((err) => {
        if (err?.status === 429) return { status: 'rate_limited' }
        console.error('[plans] Backfill site pipeline failed', row.siteId, err)
      }),
    )

    if (!isOpenAiPaused()) {
      startDirectoryBackgroundJobs(rows)
    }

    return {
      accounts: pendingAccounts.length,
      sites: pendingSites.length,
    }
  })()

  backfillInFlightByTeam.set(tid, run)
  try {
    return await run
  } finally {
    if (backfillInFlightByTeam.get(tid) === run) {
      backfillInFlightByTeam.delete(tid)
    }
  }
}

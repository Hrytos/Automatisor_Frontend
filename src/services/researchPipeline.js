import { applyFacilityFitments, updateFacility } from '../api/facilities.js'
import { getSolution, isSolutionReady } from '../api/solution.js'
import {
  ensureTeamAccountResearchRow,
  findResearchRow,
  getTeamAccountResearch,
  hasAccountContext,
  hasAccountSignals,
  hasFacilitySignalCoverage,
  hasSiteContext,
  hasSolutionFitScore,
  listTeamResearch,
  needsAccountSignalExtraction,
} from '../api/teamResearch.js'
import { getTeamId } from '../lib/teamId.js'
import { linkTeamContactsForAccount } from '../lib/seedTeamPortfolio.js'
import { supabase } from '../lib/supabaseClient.js'
import { selectAll, selectAllIn } from '../lib/supabasePages.js'
import { classifySiteFitment } from './fitment.js'
import { matchSiteAgainstExistingIcpSegments } from './icpSegments.js'
import {
  accountSignalsInsightsNeedWork,
  siteSignalsInsightsNeedWork,
} from '../lib/signalsPairState.js'
import { runAccountSignalsAndInsights, runSiteSignalsAndInsights } from './signalsInsightsRun.js'
import { mapWithConcurrency } from '../lib/mapWithConcurrency.js'
import { isOpenAiPaused } from '../lib/openAiRateLimit.js'
import {
  isAccountEligibleForProcessing,
  isAccountProcessingEligible,
  isFacilityProcessingEligible,
  isSiteEligibleForProcessing,
  loadProcessingEligibility,
} from '../plans/processingEligibility.js'
import { siteNeedsFitmentBackfill } from '../lib/portfolioCellState.js'

const activeAccountPipelines = new Set()
const activeSitePipelines = new Set()
let accountPipelineBatchBusy = false
const ICP_SITE_MATCH_CONCURRENCY = 1

function sitePipelineKey(accountId, siteId) {
  return `${accountId}:${siteId}`
}

function bareSiteId(siteId) {
  const raw = String(siteId || '').trim()
  const colon = raw.lastIndexOf(':')
  return colon >= 0 ? raw.slice(colon + 1).trim() : raw
}

/** False once the facility or account has been removed from this team's portfolio. */
async function teamStillHasSite(accountId, siteId) {
  try {
    const tid = await getTeamId()
    const sid = bareSiteId(siteId)
    if (!tid || !accountId || !sid) return false
    const { data, error } = await supabase
      .from('automatisor_team_site')
      .select('id')
      .eq('team_id', tid)
      .eq('account_id', accountId)
      .eq('site_id', sid)
      .maybeSingle()
    if (error) return true
    return Boolean(data)
  } catch {
    return true
  }
}

async function teamStillHasAccount(accountId) {
  try {
    const tid = await getTeamId()
    if (!tid || !accountId) return false
    const { data, error } = await supabase
      .from('automatisor_team_account')
      .select('account_id')
      .eq('team_id', tid)
      .eq('account_id', accountId)
      .maybeSingle()
    if (error) return true
    return Boolean(data)
  } catch {
    return true
  }
}

/**
 * Contacts for a new company often land while research is still running.
 * The add click links whoever is already in `contacts`; this pass picks up
 * people that appear once account or facility research is present.
 * Already-linked rows are skipped.
 */
async function linkContactsForProcessedAccount(accountId) {
  if (!accountId) return
  try {
    const teamId = await getTeamId()
    await linkTeamContactsForAccount(teamId, accountId)
  } catch (err) {
    console.warn('[pipeline] Failed to link contacts after processing', accountId, err)
  }
}

export function shouldDeferIcpRetry(skipped) {
  return skipped === 'waiting_for_research' || skipped === 'no_segments'
}

/** Cap per-session fitment backfill retries so an unresolvable site cannot loop forever. */
const FITMENT_MAX_ATTEMPTS = 3
const fitmentAttempts = new Map()

/** Transient failures: retry on the next poll, but only this many times per site per session. */
const ICP_MAX_ATTEMPTS = 3
const RETRYABLE_ICP_SKIPS = new Set(['scoring_failed', 'account_not_found'])
const icpAttempts = new Map()

/** Counts a failed attempt; returns true while another retry is still allowed. */
function icpAttemptsRemaining(accountId, siteId) {
  const key = sitePipelineKey(accountId, siteId)
  const attempts = (icpAttempts.get(key) || 0) + 1
  icpAttempts.set(key, attempts)
  return attempts < ICP_MAX_ATTEMPTS
}

/** Score site against saved ICP segments; stamp icpScoredAt when attempt completes. */
async function runSiteIcpMatching(accountId, siteId, { address } = {}) {
  const eligibility = await loadProcessingEligibility()
  if (eligibility.applyLimits && !isFacilityProcessingEligible(accountId, siteId, eligibility)) {
    const reason = !isSiteEligibleForProcessing(siteId, eligibility) ? 'site_queued' : 'account_queued'
    await updateFacility(accountId, siteId, { icpProcessing: false }).catch(() => {})
    console.info(`[pipeline] ICP skipped for site ${siteId}: ${reason}`)
    return { skipped: reason }
  }

  await updateFacility(accountId, siteId, {
    icpProcessing: true,
    icpProcessingAt: new Date().toISOString(),
  })
  try {
    const icpResult = await matchSiteAgainstExistingIcpSegments(accountId, siteId, { address })
    const skipped = icpResult.skipped || null
    const patch = { icpProcessing: false }
    let defer = shouldDeferIcpRetry(skipped)
    if (!defer && RETRYABLE_ICP_SKIPS.has(skipped)) {
      defer = icpAttemptsRemaining(accountId, siteId)
    }
    if (!defer) {
      patch.icpScoredAt = new Date().toISOString()
      icpAttempts.delete(sitePipelineKey(accountId, siteId))
    }
    await updateFacility(accountId, siteId, patch)
    if (skipped === 'scoring_failed') {
      console.error(
        `[pipeline] ICP scoring failed for site ${siteId} on ${icpResult.failedSegments?.length || 0} segment(s)` +
          (patch.icpScoredAt ? ' — giving up after retries (stamped)' : ' — will retry'),
      )
    } else if (skipped) {
      console.info(`[pipeline] ICP site ${siteId}: ${skipped}${patch.icpScoredAt ? ' (stamped)' : ' (will retry)'}`)
    } else if (icpResult.updated?.length) {
      console.info(
        `[pipeline] ICP segments updated for site ${siteId}:`,
        icpResult.updated.map((row) => row.segment).join(', '),
      )
    } else {
      console.info(`[pipeline] ICP site ${siteId}: scored (no segment changes)`)
    }
    return icpResult
  } catch (err) {
    const patch = { icpProcessing: false }
    if (!icpAttemptsRemaining(accountId, siteId)) {
      patch.icpScoredAt = new Date().toISOString()
      icpAttempts.delete(sitePipelineKey(accountId, siteId))
      console.error(`[pipeline] ICP matching failed for site ${siteId} — giving up after retries`, err)
    }
    await updateFacility(accountId, siteId, patch).catch(() => {})
    throw err
  }
}

/**
 * Backfill ICP matching for research-ready sites that never got an ICP pass
 * (e.g. promoted to done before ICP hook existed, or segments added later).
 */
export async function processPendingIcpSiteMatches(rows) {
  const eligibility = await loadProcessingEligibility()
  const pending = (rows || []).filter((row) => {
    if (row.planQueued) return false
    if (!row.researchReady || row.icpScoredAt || row.icpProcessing) return false
    const status = row.storedPreAssessmentStatus || row.preAssessmentStatus || ''
    if (status !== 'done') return false
    const siteId = String(row.siteId || row.facilityKey || '')
    if (!siteId) return false
    if (eligibility.applyLimits && !isFacilityProcessingEligible(row.accountId, siteId, eligibility)) {
      return false
    }
    return true
  })
  if (!pending.length) return

  await mapWithConcurrency(pending, ICP_SITE_MATCH_CONCURRENCY, (row) =>
    runSiteIcpMatching(row.accountId, row.siteId || row.facilityKey, {
      address: row.address,
    }).catch((err) => console.error('[pipeline] Pending ICP site match failed', err)),
  )
}

/**
 * Account pipeline (independent of sites):
 *   1. Wait for platform account context
 *   2. Extract up to 6 account signals → team_account_data
 */
export async function processAccountPipeline(accountId, { force = false } = {}) {
  if (!accountId) {
    return { status: 'invalid' }
  }

  if (isOpenAiPaused()) {
    return { status: 'rate_limited' }
  }

  if (!(await isAccountProcessingEligible(accountId))) {
    return { status: 'skipped', reason: 'processing_cap' }
  }

  if (!(await teamStillHasAccount(accountId))) {
    return { status: 'skipped', reason: 'removed' }
  }

  const lockKey = String(accountId)
  if (activeAccountPipelines.has(lockKey)) {
    return { status: 'in_progress' }
  }

  if (!(await teamStillHasAccount(accountId))) {
    return { status: 'skipped', reason: 'removed' }
  }

  let accountRow = await getTeamAccountResearch(accountId)
  if (!accountRow?.account_id) {
    if (!(await teamStillHasAccount(accountId))) {
      return { status: 'skipped', reason: 'removed' }
    }
    accountRow = await ensureTeamAccountResearchRow(accountId)
  }
  if (!accountRow) {
    return { status: 'no_row' }
  }

  if (!hasAccountContext(accountRow)) {
    return { status: 'waiting_for_context' }
  }

  await linkContactsForProcessedAccount(accountId)

  if (!force && !accountSignalsInsightsNeedWork(accountRow)) {
    return { status: 'complete' }
  }

  if (!(await isSolutionReady())) {
    if (force || accountSignalsInsightsNeedWork(accountRow)) {
      return { status: 'waiting_for_solution' }
    }
  }

  activeAccountPipelines.add(lockKey)
  try {
    if (!(await teamStillHasAccount(accountId))) {
      return { status: 'skipped', reason: 'removed' }
    }
    const solution = await getSolution(accountId)
    const result = await runAccountSignalsAndInsights(accountRow, { solution, force })
    if (result.status === 'waiting_for_solution') return result
    return { status: 'complete', signalCount: result.signalCount, insightCount: result.insightCount }
  } catch (err) {
    if (err?.status === 429 || /rate limit|temporarily overloaded/i.test(String(err?.message || ''))) {
      return { status: 'rate_limited' }
    }
    console.error('[pipeline] Account signal extraction failed', err)
    return { status: 'error', message: err.message }
  } finally {
    activeAccountPipelines.delete(lockKey)
  }
}

/**
 * Site pipeline:
 *   1. Wait for site context (+ account signals from account pipeline)
 *   2. Extract up to 6 site signals
 *   3. Classify fitment
 *   4. Mark facility done (View)
 */
export async function processSitePipeline(accountId, siteId, { address, force = false, skipIcp = false } = {}) {
  if (!accountId || !siteId) {
    return { status: 'invalid' }
  }

  if (isOpenAiPaused()) {
    return { status: 'rate_limited' }
  }

  const eligibility = await loadProcessingEligibility()
  if (!isFacilityProcessingEligible(accountId, siteId, eligibility)) {
    return { status: 'skipped', reason: 'processing_cap' }
  }

  if (!(await teamStillHasSite(accountId, siteId))) {
    return { status: 'skipped', reason: 'removed' }
  }

  const lockKey = sitePipelineKey(accountId, siteId)
  if (activeSitePipelines.has(lockKey)) {
    return { status: 'in_progress' }
  }

  const researchRows = await listTeamResearch(accountId)
  const row = findResearchRow(researchRows, { siteId, address })
  if (!row) {
    return { status: 'no_row' }
  }

  if (!hasSiteContext(row)) {
    return { status: 'waiting_for_context' }
  }

  await linkContactsForProcessedAccount(accountId)

  const needsSignalWork = force || siteSignalsInsightsNeedWork(row)
  if (needsSignalWork && !(await isSolutionReady())) {
    // Research itself is finished — only signals, insights and Solution Fit wait for My Solution.
    // ICP still runs: segment criteria are independent of the seller solution.
    await updateFacility(accountId, siteId, { preAssessmentStatus: 'done' })
    if (!skipIcp) {
      try {
        await runSiteIcpMatching(accountId, siteId, { address })
      } catch (err) {
        console.error('[pipeline] ICP segment match for site failed', err)
      }
    }
    return { status: 'waiting_for_solution' }
  }

  // A site with signals but no scored verdict still needs the fitment step — this backfills
  // rows whose Solution Fit predates scoring without re-extracting signals.
  if (!force && !siteSignalsInsightsNeedWork(row) && hasSolutionFitScore(row)) {
    return { status: 'complete' }
  }

  activeSitePipelines.add(lockKey)
  try {
    if (!(await teamStillHasSite(accountId, siteId))) {
      return { status: 'skipped', reason: 'removed' }
    }
    const siteLabel = row.site_address || address || `Site ${siteId}`

    if (needsSignalWork && (await isSolutionReady())) {
      const solution = await getSolution(accountId)
      const signalResult = await runSiteSignalsAndInsights(row, {
        solution,
        siteLabel,
        force,
        accountId,
        siteId,
      })
      if (signalResult.status === 'waiting_for_solution') {
        return signalResult
      }
    }

    // Fitment needs account + site signals; extraction for each scope can run in parallel elsewhere.
    if (!hasAccountSignals(row)) {
      const accountResult = await processAccountPipeline(accountId, { force })
      if (accountResult.status !== 'complete' && accountResult.status !== 'in_progress') {
        return { status: 'waiting_for_account_signals' }
      }
    } else if (force) {
      const accountResult = await processAccountPipeline(accountId, { force: true })
      if (accountResult.status !== 'complete' && accountResult.status !== 'in_progress') {
        return { status: 'waiting_for_account_signals' }
      }
    }

    if (!(await isSolutionReady())) {
      await updateFacility(accountId, siteId, { preAssessmentStatus: 'done' })
      if (!skipIcp) {
        try {
          await runSiteIcpMatching(accountId, siteId, { address })
        } catch (err) {
          console.error('[pipeline] ICP segment match for site failed', err)
        }
      }
      return { status: 'waiting_for_solution' }
    }

    const refreshedRows = await listTeamResearch(accountId)
    const refreshedRow = findResearchRow(refreshedRows, { siteId, address })
    if (!hasFacilitySignalCoverage(refreshedRow)) {
      return { status: 'extraction_incomplete' }
    }

    if (!(await teamStillHasSite(accountId, siteId))) {
      return { status: 'skipped', reason: 'removed' }
    }

    const classification = await classifySiteFitment(accountId, refreshedRow, { overwrite: true })
    if (!classification) {
      return { status: 'fitment_incomplete' }
    }
    await applyFacilityFitments(accountId, { [siteId]: classification })
    await updateFacility(accountId, siteId, { preAssessmentStatus: 'done' })

    if (!skipIcp) {
      try {
        await runSiteIcpMatching(accountId, siteId, { address })
      } catch (err) {
        console.error('[pipeline] ICP segment match for site failed', err)
      }
    }

    return { status: 'complete', fitment: classification.fitment, score: classification.score }
  } catch (err) {
    console.error('[pipeline] Site research pipeline failed', err)
    return { status: 'error', message: err.message }
  } finally {
    activeSitePipelines.delete(lockKey)
  }
}

async function executePendingAccountPipelines(accountIds) {
  const ids = [...new Set((accountIds || []).filter(Boolean))]
  if (!ids.length) return

  await mapWithConcurrency(ids, ACCOUNT_PIPELINE_CONCURRENCY, (accountId) =>
    processAccountPipeline(accountId).catch((err) => {
      if (err?.status === 429) return { status: 'rate_limited' }
      console.error('[pipeline] Pending account pipeline failed', err)
    }),
  )
}

/** Run account pipeline for portfolio accounts that have context but no signals yet. */
export async function processPendingAccountPipelines(accountIds) {
  if (accountPipelineBatchBusy) return
  accountPipelineBatchBusy = true
  try {
    await executePendingAccountPipelines(accountIds)
  } finally {
    accountPipelineBatchBusy = false
  }
}

const ACCOUNT_PIPELINE_CONCURRENCY = 1
const SITE_PIPELINE_CONCURRENCY = 3

/** Scan team portfolio for accounts needing account signal extraction. */
export async function processAllPendingAccountPipelines(teamId) {
  if (accountPipelineBatchBusy) return
  accountPipelineBatchBusy = true
  try {
    await scanAndRunPendingAccountPipelines(teamId)
  } finally {
    accountPipelineBatchBusy = false
  }
}

async function scanAndRunPendingAccountPipelines(teamId) {
  const tid = teamId || (await getTeamId())
  const links = await selectAll(
    () => supabase.from('automatisor_team_account').select('account_id').eq('team_id', tid),
    { orderColumn: 'id' },
  )

  const accountIds = links.map((l) => l.account_id).filter(Boolean)
  if (!accountIds.length) return

  const eligibility = await loadProcessingEligibility({ teamId: tid })
  const pending = []
  for (const accountId of accountIds) {
    if (
      eligibility.applyLimits &&
      !isAccountEligibleForProcessing(accountId, eligibility)
    ) {
      continue
    }
    let row = await getTeamAccountResearch(accountId, tid)
    if (!row?.account_id) {
      row = await ensureTeamAccountResearchRow(accountId, tid)
    }
    if (needsAccountSignalExtraction(row)) {
      pending.push(accountId)
    }
  }

  await executePendingAccountPipelines(pending)
}

/**
 * View rows that are still incomplete — reset to running so the site pipeline can backfill.
 * Signal-less rows only qualify once My Solution is complete, otherwise they would flip
 * between running and done on every poll.
 */
export async function reconcileIncompleteDoneSites(rows) {
  const doneRows = (rows || []).filter((row) => (row.storedPreAssessmentStatus || '') === 'done')
  const missingResearch = doneRows.filter((row) => !row.researchReady)
  const missingSignals = doneRows.filter((row) => row.researchReady && row.signalsReady === false)

  const eligible = (rows) => (rows || []).filter((row) => !row.planQueued)
  const candidates = eligible(missingResearch).map((row) => ({ row, kind: 'research' }))
  if (missingSignals.length && (await isSolutionReady())) {
    candidates.push(...eligible(missingSignals).map((row) => ({ row, kind: 'signals' })))
  }
  if (!candidates.length) return

  // The directory read can be partial or stale. Confirm against a fresh research read before
  // flipping a finished site back to "running" (which re-runs signals, fitment and ICP).
  const researchByAccount = new Map()
  const targets = []
  for (const { row, kind } of candidates) {
    const accountId = row.accountId
    if (!accountId) continue
    if (!researchByAccount.has(accountId)) {
      researchByAccount.set(
        accountId,
        await listTeamResearch(accountId).catch((err) => {
          console.warn('[pipeline] Could not verify incomplete site, leaving it as done', accountId, err)
          return null
        }),
      )
    }
    const fresh = researchByAccount.get(accountId)
    if (!fresh) continue
    const siteId = row.siteId || row.facilityKey
    const freshRow = findResearchRow(fresh, { siteId, address: row.address })
    const stillIncomplete =
      kind === 'research'
        ? !(freshRow && hasSiteContext(freshRow) && hasAccountContext(freshRow))
        : Boolean(freshRow) && siteSignalsInsightsNeedWork(freshRow)
    if (!stillIncomplete) continue
    console.info(`[pipeline] Resetting done site ${siteId} to running: ${kind} incomplete`)
    targets.push(row)
  }
  if (!targets.length) return

  await Promise.all(
    targets.map((row) =>
      updateFacility(row.accountId, row.siteId || row.facilityKey, { preAssessmentStatus: 'running' }).catch(
        (err) => console.error('[pipeline] Failed to reset incomplete done site', err),
      ),
    ),
  )
}

/** Run pipeline for all running directory rows (poll hook). */
export async function processRunningSitePipelines(rows) {
  if (isOpenAiPaused()) return
  const eligibility = await loadProcessingEligibility()
  const running = (rows || []).filter((r) => {
    if (r.planQueued) return false
    if (r.storedPreAssessmentStatus !== 'running' && r.preAssessmentStatus !== 'running') {
      return false
    }
    const siteId = String(r.siteId || r.facilityKey || '')
    if (siteId && !isFacilityProcessingEligible(r.accountId, siteId, eligibility)) {
      return false
    }
    return true
  })
  if (!running.length) return

  const accountIds = [...new Set(running.map((r) => r.accountId).filter(Boolean))]
  await processPendingAccountPipelines(accountIds)

  await mapWithConcurrency(running, SITE_PIPELINE_CONCURRENCY, (row) =>
    processSitePipeline(row.accountId, row.siteId || row.facilityKey, { address: row.address }).catch(
      (err) => console.error('[pipeline] Running row failed', err),
    ),
  )
}

/**
 * Backfill Solution Fit for research-ready sites marked done without a verdict
 * (e.g. promoted before fitment step, or solution became ready after an early done).
 */
export async function processPendingFitmentSites(rows) {
  const eligibility = await loadProcessingEligibility()
  const pending = (rows || []).filter((row) => {
    if (row.planQueued) return false
    if (!siteNeedsFitmentBackfill(row)) return false
    const siteId = String(row.siteId || row.facilityKey || '')
    if (!siteId) return false
    if (eligibility.applyLimits && !isFacilityProcessingEligible(row.accountId, siteId, eligibility)) {
      return false
    }
    if ((fitmentAttempts.get(sitePipelineKey(row.accountId, siteId)) || 0) >= FITMENT_MAX_ATTEMPTS) {
      return false
    }
    return true
  })
  if (!pending.length) return

  await mapWithConcurrency(pending, SITE_PIPELINE_CONCURRENCY, async (row) => {
    const siteId = row.siteId || row.facilityKey
    const key = sitePipelineKey(row.accountId, siteId)
    const attempt = (fitmentAttempts.get(key) || 0) + 1
    fitmentAttempts.set(key, attempt)
    try {
      const result = await processSitePipeline(row.accountId, siteId, { address: row.address })
      if (result?.status === 'complete') {
        fitmentAttempts.delete(key)
      } else if (attempt >= FITMENT_MAX_ATTEMPTS) {
        console.warn(
          `[pipeline] Fitment backfill for site ${siteId} gave up after ${attempt} attempts (last status: ${result?.status})`,
        )
      }
    } catch (err) {
      console.error('[pipeline] Pending fitment site pipeline failed', err)
    }
  })
}

/** Re-extract account + site signals for team portfolio (force overwrite). */
export async function regenerateAllTeamSignals(teamId, { accountIds: onlyAccountIds } = {}) {
  const tid = teamId || (await getTeamId())
  if (!(await isSolutionReady())) {
    return { skipped: 'incomplete_solution', accountResults: [], siteResults: [] }
  }
  const solution = await getSolution()

  const accountLinks = onlyAccountIds?.length
    ? await selectAllIn('automatisor_team_account', 'account_id', 'account_id', onlyAccountIds, {
        orderColumn: 'id',
        filter: (query) => query.eq('team_id', tid),
      })
    : await selectAll(
        () => supabase.from('automatisor_team_account').select('account_id').eq('team_id', tid),
        { orderColumn: 'id' },
      )

  const eligibility = await loadProcessingEligibility({ teamId: tid, refresh: true })
  const accountIds = (accountLinks || []).map((r) => r.account_id).filter(Boolean)
  const accountResults = []

  for (const accountId of accountIds) {
    if (
      eligibility.applyLimits &&
      !isAccountEligibleForProcessing(accountId, eligibility)
    ) {
      accountResults.push({ accountId, status: 'skipped', reason: 'processing_cap' })
      continue
    }
    const result = await processAccountPipeline(accountId, { force: true })
    accountResults.push({ accountId, ...result })
  }

  const siteLinks = onlyAccountIds?.length
    ? await selectAllIn('automatisor_team_site', 'account_id, site_id', 'account_id', onlyAccountIds, {
        orderColumn: 'id',
        filter: (query) => query.eq('team_id', tid),
      })
    : await selectAll(
        () => supabase.from('automatisor_team_site').select('account_id, site_id').eq('team_id', tid),
        { orderColumn: 'id' },
      )

  const siteResults = []
  for (const link of siteLinks || []) {
    if (
      eligibility.applyLimits &&
      !isSiteEligibleForProcessing(link.site_id, eligibility)
    ) {
      siteResults.push({
        accountId: link.account_id,
        siteId: link.site_id,
        status: 'skipped',
        reason: 'processing_cap',
      })
      continue
    }
    const { data: siteRow } = await supabase
      .from('account_sites')
      .select('full_address, street, city, state, zip')
      .eq('site_id', link.site_id)
      .maybeSingle()
    const address =
      siteRow?.full_address ||
      [siteRow?.street, siteRow?.city, siteRow?.state, siteRow?.zip].filter(Boolean).join(', ')

    const rows = await listTeamResearch(link.account_id, tid)
    const row = findResearchRow(rows, { siteId: link.site_id, address })
    if (!hasSiteContext(row)) {
      siteResults.push({ accountId: link.account_id, siteId: link.site_id, status: 'waiting_for_context' })
      continue
    }

    const siteLabel = address || `Site ${link.site_id}`
    const siteResult = await runSiteSignalsAndInsights(row, {
      solution,
      siteLabel,
      force: true,
      teamId: tid,
      accountId: link.account_id,
      siteId: link.site_id,
    })
    siteResults.push({
      accountId: link.account_id,
      siteId: link.site_id,
      status: siteResult.status,
      count: siteResult.signalCount,
      insightCount: siteResult.insightCount,
    })
  }

  return { accountResults, siteResults }
}

/**
 * After solution change: re-extract account + site signals and re-classify fitment.
 * ICP segment scoring is skipped — ICP criteria are independent of the solution.
 */
export async function regenerateTeamPortfolioAfterSolutionChange(teamId, { onProgress } = {}) {
  const tid = teamId || (await getTeamId())
  if (!(await isSolutionReady())) {
    return { skipped: 'incomplete_solution', accountResults: [], siteResults: [] }
  }

  const accountLinks = await selectAll(
    () => supabase.from('automatisor_team_account').select('account_id').eq('team_id', tid),
    { orderColumn: 'id' },
  )

  const eligibility = await loadProcessingEligibility({ teamId: tid, refresh: true })
  const accountIds = (accountLinks || []).map((r) => r.account_id).filter(Boolean)
  const accountResults = []

  for (let i = 0; i < accountIds.length; i += 1) {
    const accountId = accountIds[i]
    onProgress?.({
      phase: 'account',
      current: i + 1,
      total: accountIds.length,
      accountId,
    })
    if (
      eligibility.applyLimits &&
      !isAccountEligibleForProcessing(accountId, eligibility)
    ) {
      accountResults.push({ accountId, status: 'skipped', reason: 'processing_cap' })
      continue
    }
    const result = await processAccountPipeline(accountId, { force: true })
    accountResults.push({ accountId, ...result })
  }

  const siteLinks = await selectAll(
    () => supabase.from('automatisor_team_site').select('account_id, site_id').eq('team_id', tid),
    { orderColumn: 'id' },
  )

  const siteResults = []
  const sites = siteLinks || []

  for (let i = 0; i < sites.length; i += 1) {
    const link = sites[i]
    if (
      eligibility.applyLimits &&
      !isSiteEligibleForProcessing(link.site_id, eligibility)
    ) {
      siteResults.push({
        accountId: link.account_id,
        siteId: link.site_id,
        status: 'skipped',
        reason: 'processing_cap',
      })
      continue
    }
    const { data: siteRow } = await supabase
      .from('account_sites')
      .select('full_address, street, city, state, zip')
      .eq('site_id', link.site_id)
      .maybeSingle()
    const address =
      siteRow?.full_address ||
      [siteRow?.street, siteRow?.city, siteRow?.state, siteRow?.zip].filter(Boolean).join(', ')

    onProgress?.({
      phase: 'site',
      current: i + 1,
      total: sites.length,
      accountId: link.account_id,
      siteId: link.site_id,
      address,
    })

    const result = await processSitePipeline(link.account_id, link.site_id, {
      address,
      force: true,
      skipIcp: true,
    })
    siteResults.push({ accountId: link.account_id, siteId: link.site_id, ...result })
  }

  return { accountResults, siteResults }
}

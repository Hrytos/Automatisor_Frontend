import { applyFacilityFitments, updateFacility } from '../api/facilities.js'
import { getSolution, isSolutionReady } from '../api/solution.js'
import {
  ensureTeamAccountResearchRow,
  findResearchRow,
  getTeamAccountResearch,
  hasAccountContext,
  hasAccountInsights,
  hasAccountSignals,
  hasFacilitySignalCoverage,
  hasSiteContext,
  hasSiteInsights,
  hasSiteSignals,
  hasSolutionFitScore,
  listTeamResearch,
  needsAccountSignalExtraction,
  saveTeamAccountInsights,
  saveTeamAccountSignals,
  saveTeamSiteInsights,
  saveTeamSiteSignals,
} from '../api/teamResearch.js'
import { getTeamId } from '../lib/teamId.js'
import { linkTeamContactsForAccount } from '../lib/seedTeamPortfolio.js'
import { supabase } from '../lib/supabaseClient.js'
import {
  DEFAULT_SOLUTION_KEY,
  flattenSolutionKeyedList,
  toSolutionKeyedList,
} from '../lib/solutionKeyedData.js'
import { classifySiteFitment } from './fitment.js'
import { matchSiteAgainstExistingIcpSegments } from './icpSegments.js'
import { extractAccountSignals, extractSiteSignals } from './signalExtraction.js'
import { extractAccountInsights, extractSiteInsights } from './insightExtraction.js'
import { mapWithConcurrency } from '../lib/mapWithConcurrency.js'
import { isOpenAiPaused } from '../lib/openAiRateLimit.js'
import {
  isAccountEligibleForProcessing,
  isAccountProcessingEligible,
  isFacilityProcessingEligible,
  isSiteEligibleForProcessing,
  isSiteProcessingEligible,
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

/** Score site against saved ICP segments; stamp icpScoredAt when attempt completes. */
async function runSiteIcpMatching(accountId, siteId, { address } = {}) {
  const eligibility = await loadProcessingEligibility()
  if (eligibility.applyLimits && !isFacilityProcessingEligible(accountId, siteId, eligibility)) {
    const reason = !isSiteEligibleForProcessing(siteId, eligibility) ? 'site_queued' : 'account_queued'
    await updateFacility(accountId, siteId, { icpProcessing: false }).catch(() => {})
    console.info(`[pipeline] ICP skipped for site ${siteId}: ${reason}`)
    return { skipped: reason }
  }

  await updateFacility(accountId, siteId, { icpProcessing: true })
  try {
    const icpResult = await matchSiteAgainstExistingIcpSegments(accountId, siteId, { address })
    const skipped = icpResult.skipped || null
    const patch = { icpProcessing: false }
    if (!shouldDeferIcpRetry(skipped)) {
      patch.icpScoredAt = new Date().toISOString()
    }
    await updateFacility(accountId, siteId, patch)
    if (skipped) {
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
    await updateFacility(accountId, siteId, { icpProcessing: false }).catch(() => {})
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

  const lockKey = String(accountId)
  if (activeAccountPipelines.has(lockKey)) {
    return { status: 'in_progress' }
  }

  let accountRow = await getTeamAccountResearch(accountId)
  if (!accountRow?.account_id) {
    accountRow = await ensureTeamAccountResearchRow(accountId)
  }
  if (!accountRow) {
    return { status: 'no_row' }
  }

  if (!hasAccountContext(accountRow)) {
    return { status: 'waiting_for_context' }
  }

  await linkContactsForProcessedAccount(accountId)

  if (!force && hasAccountSignals(accountRow) && hasAccountInsights(accountRow)) {
    return { status: 'complete' }
  }

  const needsSignals = force || !hasAccountSignals(accountRow)
  if (needsSignals && !(await isSolutionReady())) {
    return { status: 'waiting_for_solution' }
  }

  activeAccountPipelines.add(lockKey)
  try {
    const solution = needsSignals ? await getSolution(accountId) : null
    const accountSignals = needsSignals
      ? await extractAccountSignals({
          solution,
          accountContext: accountRow.account_level_context,
          accountReport: accountRow.account_report,
        })
      : flattenSolutionKeyedList(accountRow.account_level_signals, {
          solutionKey: DEFAULT_SOLUTION_KEY,
          nestedKey: 'signals',
        })
    if (needsSignals) {
      await saveTeamAccountSignals(
        accountId,
        toSolutionKeyedList(accountSignals, DEFAULT_SOLUTION_KEY),
      )
    }
    const accountInsights = extractAccountInsights({
      signals: accountSignals,
      accountReport: accountRow.account_report,
      accountContext: accountRow.account_level_context,
    })
    await saveTeamAccountInsights(
      accountId,
      toSolutionKeyedList(accountInsights, DEFAULT_SOLUTION_KEY),
    )
    return { status: 'complete' }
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

  if (!(await isSiteProcessingEligible(siteId))) {
    return { status: 'skipped', reason: 'processing_cap' }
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

  const needsSignals = force || !hasSiteSignals(row)
  if ((needsSignals || !hasAccountSignals(row)) && !(await isSolutionReady())) {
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

  if (!hasAccountSignals(row)) {
    const accountResult = await processAccountPipeline(accountId, { force })
    if (accountResult.status !== 'complete') {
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

  // A site with signals but no scored verdict still needs the fitment step — this backfills
  // rows whose Solution Fit predates scoring without re-extracting signals.
  if (!force && hasSiteSignals(row) && hasSiteInsights(row) && hasSolutionFitScore(row)) {
    return { status: 'complete' }
  }

  activeSitePipelines.add(lockKey)
  try {
    const solution = needsSignals ? await getSolution(accountId) : null
    const siteLabel = row.site_address || address || `Site ${siteId}`
    const siteSignals = needsSignals
      ? await extractSiteSignals({
          solution,
          siteContext: row.site_level_context,
          siteReport: row.site_report,
          siteLabel,
        })
      : flattenSolutionKeyedList(row.facility_level_signals, {
          solutionKey: DEFAULT_SOLUTION_KEY,
          nestedKey: 'signals',
        })
    if (needsSignals) {
      await saveTeamSiteSignals(
        accountId,
        siteId,
        toSolutionKeyedList(siteSignals, DEFAULT_SOLUTION_KEY),
      )
    }
    const siteInsights = extractSiteInsights({
      signals: siteSignals,
      siteReport: row.site_report,
      siteContext: row.site_level_context,
      siteLabel,
    })
    await saveTeamSiteInsights(
      accountId,
      siteId,
      toSolutionKeyedList(siteInsights, DEFAULT_SOLUTION_KEY),
    )

    const refreshedRows = await listTeamResearch(accountId)
    const refreshedRow = findResearchRow(refreshedRows, { siteId, address })
    if (!hasFacilitySignalCoverage(refreshedRow)) {
      return { status: 'extraction_incomplete' }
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
const SITE_PIPELINE_CONCURRENCY = 1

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
  const { data: links, error: linkErr } = await supabase
    .from('automatisor_team_account')
    .select('account_id')
    .eq('team_id', tid)
  if (linkErr) throw linkErr

  const accountIds = (links || []).map((l) => l.account_id).filter(Boolean)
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

  const targets = [...missingResearch]
  if (missingSignals.length && (await isSolutionReady())) {
    targets.push(...missingSignals)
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
    if (r.storedPreAssessmentStatus !== 'running' && r.preAssessmentStatus !== 'running') {
      return false
    }
    const siteId = String(r.siteId || r.facilityKey || '')
    if (
      eligibility.applyLimits &&
      siteId &&
      !isSiteEligibleForProcessing(siteId, eligibility)
    ) {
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
    return true
  })
  if (!pending.length) return

  await mapWithConcurrency(pending, SITE_PIPELINE_CONCURRENCY, (row) =>
    processSitePipeline(row.accountId, row.siteId || row.facilityKey, { address: row.address }).catch(
      (err) => console.error('[pipeline] Pending fitment site pipeline failed', err),
    ),
  )
}

/** Re-extract account + site signals for team portfolio (force overwrite). */
export async function regenerateAllTeamSignals(teamId, { accountIds: onlyAccountIds } = {}) {
  const tid = teamId || (await getTeamId())
  if (!(await isSolutionReady())) {
    return { skipped: 'incomplete_solution', accountResults: [], siteResults: [] }
  }
  const solution = await getSolution()

  let accountQuery = supabase
    .from('automatisor_team_account')
    .select('account_id')
    .eq('team_id', tid)
  if (onlyAccountIds?.length) {
    accountQuery = accountQuery.in('account_id', onlyAccountIds)
  }
  const { data: accountLinks, error: acctErr } = await accountQuery
  if (acctErr) throw acctErr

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

  let siteQuery = supabase
    .from('automatisor_team_site')
    .select('account_id, site_id')
    .eq('team_id', tid)
  if (onlyAccountIds?.length) {
    siteQuery = siteQuery.in('account_id', onlyAccountIds)
  }
  const { data: siteLinks, error: siteErr } = await siteQuery
  if (siteErr) throw siteErr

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

    const siteSignals = await extractSiteSignals({
      solution,
      siteContext: row.site_level_context,
      siteReport: row.site_report,
      siteLabel: address || `Site ${link.site_id}`,
    })
    await saveTeamSiteSignals(
      link.account_id,
      link.site_id,
      toSolutionKeyedList(siteSignals, DEFAULT_SOLUTION_KEY),
      tid,
    )
    const siteInsights = extractSiteInsights({
      signals: siteSignals,
      siteReport: row.site_report,
      siteContext: row.site_level_context,
      siteLabel: address || `Site ${link.site_id}`,
    })
    await saveTeamSiteInsights(
      link.account_id,
      link.site_id,
      toSolutionKeyedList(siteInsights, DEFAULT_SOLUTION_KEY),
      tid,
    )
    siteResults.push({
      accountId: link.account_id,
      siteId: link.site_id,
      status: 'complete',
      count: siteSignals.length,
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

  const { data: accountLinks, error: acctErr } = await supabase
    .from('automatisor_team_account')
    .select('account_id')
    .eq('team_id', tid)
  if (acctErr) throw acctErr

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

  const { data: siteLinks, error: siteErr } = await supabase
    .from('automatisor_team_site')
    .select('account_id, site_id')
    .eq('team_id', tid)
  if (siteErr) throw siteErr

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

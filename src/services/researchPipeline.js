import { applyFacilityFitments, updateFacility } from '../api/facilities.js'
import { getSolution } from '../api/solution.js'
import {
  ensureTeamAccountResearchRow,
  findResearchRow,
  getTeamAccountResearch,
  hasAccountContext,
  hasAccountInsights,
  hasAccountSignals,
  hasSiteContext,
  hasSiteInsights,
  hasSiteSignals,
  isFacilityPipelineComplete,
  listTeamResearch,
  needsAccountSignalExtraction,
  saveTeamAccountInsights,
  saveTeamAccountSignals,
  saveTeamSiteInsights,
  saveTeamSiteSignals,
} from '../api/teamResearch.js'
import { getTeamId } from '../lib/teamId.js'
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

const activeAccountPipelines = new Set()
const activeSitePipelines = new Set()
const ICP_SITE_MATCH_CONCURRENCY = 2

function sitePipelineKey(accountId, siteId) {
  return `${accountId}:${siteId}`
}

/** Score site against saved ICP segments; stamp icpScoredAt when attempt completes. */
async function runSiteIcpMatching(accountId, siteId, { address } = {}) {
  await updateFacility(accountId, siteId, { icpProcessing: true })
  try {
    const icpResult = await matchSiteAgainstExistingIcpSegments(accountId, siteId, { address })
    const deferRetry =
      icpResult.skipped === 'not_icp_eligible' ||
      icpResult.skipped === 'invalid' ||
      icpResult.skipped === 'no_segments'
    const patch = { icpProcessing: false }
    if (!deferRetry) {
      patch.icpScoredAt = new Date().toISOString()
    }
    await updateFacility(accountId, siteId, patch)
    if (icpResult.updated?.length) {
      console.info(
        `[pipeline] ICP segments updated for site ${siteId}:`,
        icpResult.updated.map((row) => row.segment).join(', '),
      )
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
  const pending = (rows || []).filter((row) => {
    if (!row.researchReady || row.icpScoredAt || row.icpProcessing) return false
    const status = row.storedPreAssessmentStatus || row.preAssessmentStatus || ''
    if (status !== 'done') return false
    return !!(row.siteId || row.facilityKey)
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

  if (!force && hasAccountSignals(accountRow) && hasAccountInsights(accountRow)) {
    return { status: 'complete' }
  }

  activeAccountPipelines.add(lockKey)
  try {
    const needsSignals = force || !hasAccountSignals(accountRow)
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

  if (!force && hasSiteSignals(row) && hasSiteInsights(row)) {
    return { status: 'complete' }
  }

  activeSitePipelines.add(lockKey)
  try {
    const needsSignals = force || !hasSiteSignals(row)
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
    if (!isFacilityPipelineComplete(refreshedRow)) {
      return { status: 'extraction_incomplete' }
    }

    const fitment = await classifySiteFitment(accountId, refreshedRow, { overwrite: true })
    await applyFacilityFitments(accountId, { [siteId]: { fitment } })
    await updateFacility(accountId, siteId, { preAssessmentStatus: 'done' })

    if (!skipIcp) {
      try {
        await runSiteIcpMatching(accountId, siteId, { address })
      } catch (err) {
        console.error('[pipeline] ICP segment match for site failed', err)
      }
    }

    return { status: 'complete', fitment }
  } catch (err) {
    console.error('[pipeline] Site research pipeline failed', err)
    return { status: 'error', message: err.message }
  } finally {
    activeSitePipelines.delete(lockKey)
  }
}

/** Run account pipeline for portfolio accounts that have context but no signals yet. */
export async function processPendingAccountPipelines(accountIds) {
  const ids = [...new Set((accountIds || []).filter(Boolean))]
  if (!ids.length) return

  await Promise.all(
    ids.map((accountId) =>
      processAccountPipeline(accountId).catch((err) =>
        console.error('[pipeline] Pending account pipeline failed', err),
      ),
    ),
  )
}

const SITE_PIPELINE_CONCURRENCY = 2

/** Scan team portfolio for accounts needing account signal extraction. */
export async function processAllPendingAccountPipelines(teamId) {
  const tid = teamId || (await getTeamId())
  const { data: links, error: linkErr } = await supabase
    .from('automatisor_team_account')
    .select('account_id')
    .eq('team_id', tid)
  if (linkErr) throw linkErr

  const accountIds = (links || []).map((l) => l.account_id).filter(Boolean)
  if (!accountIds.length) return

  const pending = []
  for (const accountId of accountIds) {
    let row = await getTeamAccountResearch(accountId, tid)
    if (!row?.account_id) {
      row = await ensureTeamAccountResearchRow(accountId, tid)
    }
    if (needsAccountSignalExtraction(row)) {
      pending.push(accountId)
    }
  }

  await processPendingAccountPipelines(pending)
}

/** Legacy View rows missing signals — reset to running so site pipeline can backfill. */
export async function reconcileIncompleteDoneSites(rows) {
  const targets = (rows || []).filter((row) => {
    const stored = row.storedPreAssessmentStatus || ''
    return stored === 'done' && !row.researchReady
  })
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
  const running = (rows || []).filter(
    (r) => r.storedPreAssessmentStatus === 'running' || r.preAssessmentStatus === 'running',
  )
  if (!running.length) return

  const accountIds = [...new Set(running.map((r) => r.accountId).filter(Boolean))]
  await processPendingAccountPipelines(accountIds)

  await mapWithConcurrency(running, SITE_PIPELINE_CONCURRENCY, (row) =>
    processSitePipeline(row.accountId, row.siteId || row.facilityKey, { address: row.address }).catch(
      (err) => console.error('[pipeline] Running row failed', err),
    ),
  )
}

/** Re-extract account + site signals for team portfolio (force overwrite). */
export async function regenerateAllTeamSignals(teamId, { accountIds: onlyAccountIds } = {}) {
  const tid = teamId || (await getTeamId())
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

  const accountIds = (accountLinks || []).map((r) => r.account_id).filter(Boolean)
  const accountResults = []

  for (const accountId of accountIds) {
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

  const { data: accountLinks, error: acctErr } = await supabase
    .from('automatisor_team_account')
    .select('account_id')
    .eq('team_id', tid)
  if (acctErr) throw acctErr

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

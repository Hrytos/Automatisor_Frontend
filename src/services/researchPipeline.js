import { applyFacilityFitments, updateFacility } from '../api/facilities.js'
import { getSolution } from '../api/solution.js'
import {
  ensureTeamAccountResearchRow,
  findResearchRow,
  getTeamAccountResearch,
  hasAccountContext,
  hasAccountSignals,
  hasSiteContext,
  isFacilityPipelineComplete,
  listTeamResearch,
  needsAccountSignalExtraction,
  saveTeamAccountSignals,
  saveTeamSiteSignals,
} from '../api/teamResearch.js'
import { getTeamId } from '../lib/teamId.js'
import { supabase } from '../lib/supabaseClient.js'
import { DEFAULT_SOLUTION_KEY, toSolutionKeyedList } from '../lib/solutionKeyedData.js'
import { classifySiteFitment } from './fitment.js'
import { extractAccountSignals, extractSiteSignals } from './signalExtraction.js'

const activeAccountPipelines = new Set()
const activeSitePipelines = new Set()

function sitePipelineKey(accountId, siteId) {
  return `${accountId}:${siteId}`
}

/**
 * Account pipeline (independent of sites):
 *   1. Wait for platform account context
 *   2. Extract 6 account signals → team_account_data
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

  if (!force && hasAccountSignals(accountRow)) {
    return { status: 'complete' }
  }

  activeAccountPipelines.add(lockKey)
  try {
    const solution = await getSolution(accountId)
    const accountSignals = await extractAccountSignals({
      solution,
      accountContext: accountRow.account_level_context,
    })
    await saveTeamAccountSignals(accountId, toSolutionKeyedList(accountSignals, DEFAULT_SOLUTION_KEY))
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
 *   2. Extract 6 site signals
 *   3. Classify fitment
 *   4. Mark facility done (View)
 */
export async function processSitePipeline(accountId, siteId, { address } = {}) {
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
    const accountResult = await processAccountPipeline(accountId)
    if (accountResult.status !== 'complete') {
      return { status: 'waiting_for_account_signals' }
    }
  }

  activeSitePipelines.add(lockKey)
  try {
    const solution = await getSolution(accountId)
    const siteLabel = row.site_address || address || `Site ${siteId}`

    const siteSignals = await extractSiteSignals({
      solution,
      siteContext: row.site_level_context,
      siteLabel,
    })
    await saveTeamSiteSignals(
      accountId,
      siteId,
      toSolutionKeyedList(siteSignals, DEFAULT_SOLUTION_KEY),
    )

    const refreshedRows = await listTeamResearch(accountId)
    const refreshedRow = findResearchRow(refreshedRows, { siteId, address })
    if (!isFacilityPipelineComplete(refreshedRow)) {
      return { status: 'extraction_incomplete' }
    }

    const fitment = await classifySiteFitment(accountId, refreshedRow, { overwrite: true })
    await applyFacilityFitments(accountId, { [siteId]: { fitment } })
    await updateFacility(accountId, siteId, { preAssessmentStatus: 'done' })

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

  await Promise.all(
    running.map((row) =>
      processSitePipeline(row.accountId, row.siteId || row.facilityKey, { address: row.address }).catch(
        (err) => console.error('[pipeline] Running row failed', err),
      ),
    ),
  )
}

import {
  listFacilities,
  listAccountSiteCatalogForPanel,
  promoteSiteToTeamPortfolio,
  updateFacility,
  listFacilitiesDirectory,
} from '../api/facilities.js'
import {
  loadCanProcessSiteResearch,
  isFacilityPlanQueued,
  isFacilityProcessingEligible,
  normalizeFacilitySiteId,
  processingGateFromPlanContext,
} from '../plans/index.js'
import {
  isAddressPreAssessmentReady,
  listTeamResearch,
} from '../api/teamResearch.js'
import {
  processPendingAccountPipelines,
  processRunningSitePipelines,
  processSitePipeline,
  processPendingFitmentSites,
  processPendingIcpSiteMatches,
  reconcileIncompleteDoneSites,
} from './researchPipeline.js'
import { isOpenAiPaused } from '../lib/openAiRateLimit.js'
import { siteNeedsFitmentBackfill } from '../lib/portfolioCellState.js'

/**
 * Shared research flow for Facilities page + Prospect FacilitiesPanel.
 *
 * Fetch (fast) is separate from background jobs (LLM pipelines + ICP).
 */

let directoryJobsRunning = false
const directoryJobCompleteListeners = new Set()
const accountJobsRunning = new Set()
const accountJobCompleteListeners = new Map()

function addDirectoryJobCompleteListener(onComplete) {
  if (typeof onComplete !== 'function') return
  directoryJobCompleteListeners.add(onComplete)
}

function removeDirectoryJobCompleteListener(onComplete) {
  if (typeof onComplete !== 'function') return
  directoryJobCompleteListeners.delete(onComplete)
}

function notifyDirectoryJobCompleteListeners() {
  if (!directoryJobCompleteListeners.size) return
  const listeners = [...directoryJobCompleteListeners]
  directoryJobCompleteListeners.clear()
  for (const listener of listeners) {
    try {
      listener()
    } catch (err) {
      console.error('[pipeline] Directory job onComplete failed', err)
    }
  }
}

function addAccountJobCompleteListener(accountId, onComplete) {
  if (typeof onComplete !== 'function') return
  const lockKey = String(accountId || '')
  if (!lockKey) return
  if (!accountJobCompleteListeners.has(lockKey)) {
    accountJobCompleteListeners.set(lockKey, new Set())
  }
  accountJobCompleteListeners.get(lockKey).add(onComplete)
}

function removeAccountJobCompleteListener(accountId, onComplete) {
  if (typeof onComplete !== 'function') return
  accountJobCompleteListeners.get(String(accountId || ''))?.delete(onComplete)
}

function notifyAccountJobCompleteListeners(accountId) {
  const lockKey = String(accountId || '')
  const listeners = accountJobCompleteListeners.get(lockKey)
  if (!listeners?.size) return
  const batch = [...listeners]
  accountJobCompleteListeners.delete(lockKey)
  for (const listener of batch) {
    try {
      listener()
    } catch (err) {
      console.error('[pipeline] Account job onComplete failed', err)
    }
  }
}

export function isRowPlanQueued(row, processingGate = null) {
  if (row?.planQueued != null) return Boolean(row.planQueued)
  if (!processingGate?.applyLimits || !row) return false
  const siteId = normalizeFacilitySiteId(row.siteId || row.facilityKey)
  return isFacilityPlanQueued(row.accountId, siteId, processingGate)
}

export { siteNeedsFitmentBackfill } from '../lib/portfolioCellState.js'

/** True when this row still needs site pipeline and/or ICP scoring. */
export function siteNeedsBackgroundProcessing(row, { hasIcpSegments = true, processingGate = null } = {}) {
  if (!row) return false
  if (isRowPlanQueued(row, processingGate)) return false
  if (row.preAssessmentStatus === 'running' || row.storedPreAssessmentStatus === 'running') return true
  if (row.icpProcessing) return true
  if (siteNeedsFitmentBackfill(row)) return true
  if (
    hasIcpSegments &&
    row.researchReady &&
    row.preAssessmentStatus === 'done' &&
    !row.icpScoredAt
  ) {
    return true
  }
  return false
}

export function isAnySiteProcessing(rows, { hasIcpSegments = true, processingGate = null } = {}) {
  return (rows || []).some((row) =>
    siteNeedsBackgroundProcessing(row, { hasIcpSegments, processingGate }),
  )
}

async function reconcilePlanQueuedIcpFlags(rows) {
  await Promise.all(
    (rows || []).map(async (row) => {
      if (!row?.planQueued || !row.icpProcessing) return
      const siteId = normalizeFacilitySiteId(row.siteId || row.facilityKey)
      await updateFacility(row.accountId, siteId, { icpProcessing: false }).catch(() => {})
    }),
  )
}

async function loadFacilitiesPlanGate() {
  const { fetchTeamOnboardingComplete } = await import('../lib/teamOnboarding.js')
  const { getTeamPlanContext } = await import('../plans/resolveTeamPlan.js')
  const [plan, onboardingComplete] = await Promise.all([
    getTeamPlanContext(),
    fetchTeamOnboardingComplete().catch(() => true),
  ])
  return processingGateFromPlanContext(plan, {
    onboardingComplete: Boolean(onboardingComplete),
  })
}

/** Attach planQueued; clear stale icpProcessing on queued rows for UI + job gating. */
export function enrichFacilitiesWithPlanGate(rows, gate) {
  return (rows || []).map((row) => {
    const siteId = normalizeFacilitySiteId(row.siteId || row.facilityKey)
    const planQueued = isFacilityPlanQueued(row.accountId, siteId, gate)
    if (planQueued && row.icpProcessing) {
      return { ...row, planQueued, icpProcessing: false }
    }
    return { ...row, planQueued }
  })
}

async function ensureEnrichedFacilitiesRows(rows) {
  const batch = rows || []
  if (!batch.length) return batch
  if (batch.every((row) => row.planQueued != null)) return batch
  const gate = await loadFacilitiesPlanGate()
  return enrichFacilitiesWithPlanGate(batch, gate)
}

/** Fast directory read — enriches rows with planQueued; no LLM work. */
export async function fetchFacilitiesDirectory() {
  const [rows, gate] = await Promise.all([listFacilitiesDirectory(), loadFacilitiesPlanGate()])
  const enriched = enrichFacilitiesWithPlanGate(rows, gate)
  const stuckIcp = (rows || []).filter((row, index) => row.icpProcessing && enriched[index]?.planQueued)
  if (stuckIcp.length) {
    void reconcilePlanQueuedIcpFlags(
      stuckIcp.map((row, index) => ({ ...row, planQueued: enriched[index].planQueued })),
    )
  }
  return enriched
}

/**
 * Run site pipelines + pending ICP in the background (non-blocking).
 * Calls onComplete when the batch finishes so the UI can refresh rows.
 */
export function startDirectoryBackgroundJobs(rows, { onComplete } = {}) {
  addDirectoryJobCompleteListener(onComplete)

  if (directoryJobsRunning) return false

  if (isOpenAiPaused()) {
    removeDirectoryJobCompleteListener(onComplete)
    return false
  }

  directoryJobsRunning = true

  void (async () => {
    let didWork = false
    try {
      const batch = await ensureEnrichedFacilitiesRows(rows)
      if (!isAnySiteProcessing(batch, { hasIcpSegments: true })) return

      didWork = true
      await reconcilePlanQueuedIcpFlags(batch)
      await reconcileIncompleteDoneSites(batch)
      await processRunningSitePipelines(batch)
      await processPendingFitmentSites(batch)
      await processPendingIcpSiteMatches(batch)
    } catch (err) {
      console.error('[pipeline] Directory background jobs failed', err)
    } finally {
      directoryJobsRunning = false
      // Nothing ran, so nothing changed: skip the "refresh after jobs" reload that would
      // otherwise feed the poll loop with a full directory fetch every cycle.
      if (didWork) notifyDirectoryJobCompleteListeners()
      else removeDirectoryJobCompleteListener(onComplete)
    }
  })()

  return true
}

/** Re-kick directory jobs when the first batch was already running or new work appeared. */
export function kickDirectoryBackgroundJobsIfNeeded(
  rows,
  { onComplete, hasIcpSegments = true, processingGate = null } = {},
) {
  if (directoryJobsRunning) return false
  if (!isAnySiteProcessing(rows, { hasIcpSegments, processingGate })) return false
  return startDirectoryBackgroundJobs(rows, { onComplete })
}

/**
 * @deprecated Use fetchFacilitiesDirectory + startDirectoryBackgroundJobs separately.
 */
export async function promoteRunningDirectoryRows(rows) {
  startDirectoryBackgroundJobs(rows)
  return rows
}

/**
 * Promote running facilities through the full site pipeline (signals, fitment, ICP).
 */
export async function promoteRunningFacilities(accountId, facilities) {
  if (!accountId || !facilities?.length) return facilities || []

  const research = await listTeamResearch(accountId)
  const promotedKeys = new Set()

  await Promise.all(
    facilities.map(async (f) => {
      if (f.storedPreAssessmentStatus !== 'running' && f.preAssessmentStatus !== 'running') return
      if (!isAddressPreAssessmentReady(research, f.address, f.facilityKey ?? f.key)) return
      const facilityKey = f.facilityKey ?? f.key
      const result = await processSitePipeline(accountId, facilityKey, { address: f.address }).catch(
        (err) => {
          console.error('[pipeline] Promote running facility failed', err)
          return { status: 'error' }
        },
      )
      if (result?.status === 'complete') {
        promotedKeys.add(String(facilityKey))
      }
    }),
  )

  if (!promotedKeys.size) return facilities

  return facilities.map((f) => {
    const key = String(f.facilityKey ?? f.key)
    return promotedKeys.has(key) ? { ...f, preAssessmentStatus: 'done' } : f
  })
}

/** Mark running and kick site pipeline without blocking on LLM completion. */
export async function runFacilityResearch(accountId, facilityKey, { catalogMode = false } = {}) {
  if (!accountId || facilityKey == null || facilityKey === '') {
    throw new Error('accountId and facilityKey are required')
  }

  const siteId = String(facilityKey)

  let target = null
  if (catalogMode) {
    const catalog = await listAccountSiteCatalogForPanel(accountId)
    target = catalog.find((f) => String(f.key) === siteId)
  } else {
    const facilities = await listFacilities(accountId)
    target = facilities.find((f) => String(f.key) === siteId)
  }

  const platformDone = target?.storedPreAssessmentStatus === 'done'
  const displayDone = target?.preAssessmentStatus === 'done'
  const researchReady = !!target?.researchReady
  let promoted = false

  const notifySiteRequest = async () => {
    const { notifyResearchRequest } = await import('../lib/researchNotify.js')
    await notifyResearchRequest({ accountId, siteId })
  }

  if (!target?.inPortfolio) {
    await promoteSiteToTeamPortfolio(accountId, siteId, { siteAddress: target?.address })
    promoted = true
    if (platformDone) {
      await notifySiteRequest()
      return { promoted: true, started: false }
    }
  } else if (platformDone && (researchReady || displayDone)) {
    return { promoted: false, started: false }
  }

  const processGate = await loadCanProcessSiteResearch(accountId, siteId, { refresh: true })
  if (!processGate.allowed) {
    if (promoted) await notifySiteRequest()
    return { promoted, started: false }
  }

  await updateFacility(accountId, facilityKey, { preAssessmentStatus: 'running' })

  void processSitePipeline(accountId, facilityKey, { address: target?.address }).catch((err) => {
    console.error('[research] Site pipeline failed (status stays running):', err)
  })
  await notifySiteRequest()
  return { promoted, started: true }
}

/** Kick pipeline for running facilities on one account (Prospect panel poll). */
export function startAccountBackgroundJobs(accountId, facilities, { onComplete } = {}) {
  const lockKey = String(accountId || '')
  if (!lockKey) return false

  addAccountJobCompleteListener(lockKey, onComplete)

  const active = (facilities || []).filter((row) => !isRowPlanQueued(row))
  const running = active.filter(
    (f) => f.storedPreAssessmentStatus === 'running' || f.preAssessmentStatus === 'running',
  )
  const fitmentPending = active.filter((f) => siteNeedsFitmentBackfill(f))
  const icpPending = active.filter(
    (f) =>
      f.researchReady &&
      f.preAssessmentStatus === 'done' &&
      !f.icpScoredAt &&
      !f.icpProcessing,
  )
  if (!running.length && !fitmentPending.length && !icpPending.length) {
    removeAccountJobCompleteListener(lockKey, onComplete)
    return false
  }

  if (accountJobsRunning.has(lockKey)) return false

  accountJobsRunning.add(lockKey)

  void (async () => {
    try {
      await processPendingAccountPipelines([accountId]).catch((err) =>
        console.error('[pipeline] Pending account pipelines failed', err),
      )
      await Promise.all(
        running.map((f) =>
          processSitePipeline(accountId, f.key, { address: f.address }).catch((err) =>
            console.error('[pipeline] Account running facility failed', err),
          ),
        ),
      )
      await Promise.all(
        fitmentPending.map((f) =>
          processSitePipeline(accountId, f.key, { address: f.address }).catch((err) =>
            console.error('[pipeline] Account pending fitment failed', err),
          ),
        ),
      )
      await processPendingIcpSiteMatches(
        icpPending.map((f) => ({
          accountId,
          siteId: f.key,
          facilityKey: f.key,
          address: f.address,
          researchReady: !!f.researchReady,
          icpScoredAt: f.icpScoredAt ?? null,
          icpProcessing: f.icpProcessing ?? false,
          preAssessmentStatus: f.preAssessmentStatus,
          storedPreAssessmentStatus: f.storedPreAssessmentStatus,
        })),
      )
    } catch (err) {
      console.error('[pipeline] Account background jobs failed', err)
    } finally {
      accountJobsRunning.delete(lockKey)
      notifyAccountJobCompleteListeners(lockKey)
    }
  })()

  return true
}

/** Re-kick account jobs when the first batch was already running or new work appeared. */
export function kickAccountBackgroundJobsIfNeeded(
  accountId,
  facilities,
  { onComplete, hasIcpSegments = true, processingGate = null } = {},
) {
  if (accountJobsRunning.has(String(accountId || ''))) return false
  if (!isAnySiteProcessing(facilities, { hasIcpSegments, processingGate })) return false
  return startAccountBackgroundJobs(accountId, facilities, { onComplete })
}

/** @deprecated Use startAccountBackgroundJobs */
export async function processRunningFacilitiesForAccount(accountId, facilities) {
  return new Promise((resolve) => {
    startAccountBackgroundJobs(accountId, facilities, { onComplete: resolve })
  })
}

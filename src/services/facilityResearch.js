import { listFacilities, updateFacility, listFacilitiesDirectory } from '../api/facilities.js'
import {
  isAddressPreAssessmentReady,
  listTeamResearch,
} from '../api/teamResearch.js'
import {
  processAllPendingAccountPipelines,
  processRunningSitePipelines,
  processSitePipeline,
  processPendingIcpSiteMatches,
  reconcileIncompleteDoneSites,
} from './researchPipeline.js'

/**
 * Shared research flow for Facilities page + Prospect FacilitiesPanel.
 *
 * Fetch (fast) is separate from background jobs (LLM pipelines + ICP).
 */

let directoryJobsRunning = false
const accountJobsRunning = new Set()

/** True when this row still needs site pipeline and/or ICP scoring. */
export function siteNeedsBackgroundProcessing(row, { hasIcpSegments = true } = {}) {
  if (!row) return false
  if (row.preAssessmentStatus === 'running' || row.storedPreAssessmentStatus === 'running') return true
  if (row.icpProcessing) return true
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

export function isAnySiteProcessing(rows, { hasIcpSegments = true } = {}) {
  return (rows || []).some((row) => siteNeedsBackgroundProcessing(row, { hasIcpSegments }))
}

/** Fast directory read — no LLM work. */
export async function fetchFacilitiesDirectory() {
  return listFacilitiesDirectory()
}

/**
 * Run site pipelines + pending ICP in the background (non-blocking).
 * Calls onComplete when the batch finishes so the UI can refresh rows.
 */
export function startDirectoryBackgroundJobs(rows, { onComplete } = {}) {
  if (directoryJobsRunning) return false
  directoryJobsRunning = true

  void (async () => {
    try {
      await processAllPendingAccountPipelines().catch((err) =>
        console.error('[pipeline] Pending account pipelines failed', err),
      )
      await reconcileIncompleteDoneSites(rows)
      await processRunningSitePipelines(rows)
      await processPendingIcpSiteMatches(rows)
    } catch (err) {
      console.error('[pipeline] Directory background jobs failed', err)
    } finally {
      directoryJobsRunning = false
      onComplete?.()
    }
  })()

  return true
}

/** Re-kick directory jobs when the first batch was already running or new work appeared. */
export function kickDirectoryBackgroundJobsIfNeeded(rows, options) {
  if (directoryJobsRunning) return false
  if (!isAnySiteProcessing(rows, { hasIcpSegments: true })) return false
  return startDirectoryBackgroundJobs(rows, options)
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
export async function runFacilityResearch(accountId, facilityKey) {
  if (!accountId || facilityKey == null || facilityKey === '') {
    throw new Error('accountId and facilityKey are required')
  }

  const facilities = await listFacilities(accountId)
  const target = facilities.find((f) => String(f.key) === String(facilityKey))

  await updateFacility(accountId, facilityKey, { preAssessmentStatus: 'running' })

  void processSitePipeline(accountId, facilityKey, { address: target?.address }).catch((err) => {
    console.error('[research] Site pipeline failed (status stays running):', err)
  })
}

/** Kick pipeline for running facilities on one account (Prospect panel poll). */
export function startAccountBackgroundJobs(accountId, facilities, { onComplete } = {}) {
  const lockKey = String(accountId || '')
  if (!lockKey || accountJobsRunning.has(lockKey)) return false

  const running = (facilities || []).filter(
    (f) => f.storedPreAssessmentStatus === 'running' || f.preAssessmentStatus === 'running',
  )
  const icpPending = (facilities || []).filter(
    (f) =>
      f.researchReady &&
      f.preAssessmentStatus === 'done' &&
      !f.icpScoredAt &&
      !f.icpProcessing,
  )
  if (!running.length && !icpPending.length) return false

  accountJobsRunning.add(lockKey)

  void (async () => {
    try {
      await processAllPendingAccountPipelines([accountId]).catch((err) =>
        console.error('[pipeline] Pending account pipelines failed', err),
      )
      await Promise.all(
        running.map((f) =>
          processSitePipeline(accountId, f.key, { address: f.address }).catch((err) =>
            console.error('[pipeline] Account running facility failed', err),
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
      onComplete?.()
    }
  })()

  return true
}

/** Re-kick account jobs when the first batch was already running or new work appeared. */
export function kickAccountBackgroundJobsIfNeeded(accountId, facilities, options) {
  if (accountJobsRunning.has(String(accountId || ''))) return false
  if (!isAnySiteProcessing(facilities, { hasIcpSegments: true })) return false
  return startAccountBackgroundJobs(accountId, facilities, options)
}

/** @deprecated Use startAccountBackgroundJobs */
export async function processRunningFacilitiesForAccount(accountId, facilities) {
  return new Promise((resolve) => {
    startAccountBackgroundJobs(accountId, facilities, { onComplete: resolve })
  })
}

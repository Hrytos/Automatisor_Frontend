import { listFacilities, updateFacility } from '../api/facilities.js'
import {
  isAddressPreAssessmentReady,
  listTeamResearch,
} from '../api/teamResearch.js'
import {
  processAllPendingAccountPipelines,
  processRunningSitePipelines,
  processSitePipeline,
  reconcileIncompleteDoneSites,
} from './researchPipeline.js'

/**
 * Shared research flow for Facilities page + Prospect FacilitiesPanel.
 *
 * Account add → account pipeline (context → account signals).
 * Site Request / Add → running → site pipeline (site signals → fitment → done).
 */

/**
 * Promote running → done when pipeline completed (also set by processSitePipeline).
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
      await updateFacility(accountId, facilityKey, { preAssessmentStatus: 'done' })
      promotedKeys.add(String(facilityKey))
    }),
  )

  if (!promotedKeys.size) return facilities

  return facilities.map((f) => {
    const key = String(f.facilityKey ?? f.key)
    return promotedKeys.has(key) ? { ...f, preAssessmentStatus: 'done' } : f
  })
}

/** Poll hook for facilities directory — account + site pipelines for running rows. */
export async function promoteRunningDirectoryRows(rows) {
  if (!rows?.length) return rows || []
  await processAllPendingAccountPipelines().catch((err) =>
    console.error('[pipeline] Pending account pipelines failed', err),
  )
  await reconcileIncompleteDoneSites(rows)
  await processRunningSitePipelines(rows)
  return rows
}

export async function runFacilityResearch(accountId, facilityKey) {
  if (!accountId || facilityKey == null || facilityKey === '') {
    throw new Error('accountId and facilityKey are required')
  }

  const facilities = await listFacilities(accountId)
  const target = facilities.find((f) => String(f.key) === String(facilityKey))

  await updateFacility(accountId, facilityKey, { preAssessmentStatus: 'running' })

  try {
    await processSitePipeline(accountId, facilityKey, { address: target?.address })
  } catch (err) {
    console.error('[research] Site pipeline failed (status stays running):', err)
  }
}

/** Kick pipeline for running facilities on one account (Prospect panel poll). */
export async function processRunningFacilitiesForAccount(accountId, facilities) {
  const running = (facilities || []).filter(
    (f) => f.storedPreAssessmentStatus === 'running' || f.preAssessmentStatus === 'running',
  )
  if (!running.length) return

  await processAllPendingAccountPipelines().catch((err) =>
    console.error('[pipeline] Pending account pipelines failed', err),
  )

  await Promise.all(
    running.map((f) =>
      processSitePipeline(accountId, f.key, { address: f.address }).catch((err) =>
        console.error('[pipeline] Account running facility failed', err),
      ),
    ),
  )
}

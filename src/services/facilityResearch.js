import { listFacilities, updateFacility } from '../api/facilities.js'
import {
  isAddressResearchReady,
  listCustomerSiteResearch,
} from '../api/customerSitesResearch.js'
import { runFitmentForAccount } from './fitment.js'

/**
 * Shared research flow for Facilities page + Prospect FacilitiesPanel.
 *
 * Request → running (persisted) → done (View) only when that site has
 * facility_level_signals AND site_level_context on automatisor_customer_sites.
 */

/**
 * Promote running → done for facilities that have signals + site context.
 * facilities items need: address, preAssessmentStatus, and facilityKey (or key).
 */
export async function promoteRunningFacilities(accountId, facilities) {
  if (!accountId || !facilities?.length) return facilities || []

  const research = await listCustomerSiteResearch(accountId)
  const promotedKeys = new Set()

  await Promise.all(
    facilities.map(async (f) => {
      if (f.preAssessmentStatus !== 'running') return
      if (!isAddressResearchReady(research, f.address, f.facilityKey ?? f.key)) return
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

/**
 * Directory rows use composite key + facilityKey + accountId.
 * Promote any running sites that are research-ready.
 */
export async function promoteRunningDirectoryRows(rows) {
  if (!rows?.length) return rows || []

  const running = rows.filter((r) => r.preAssessmentStatus === 'running')
  if (!running.length) return rows

  const byAccount = new Map()
  for (const row of running) {
    if (!row.accountId) continue
    if (!byAccount.has(row.accountId)) byAccount.set(row.accountId, [])
    byAccount.get(row.accountId).push(row)
  }

  const doneKeys = new Set()
  await Promise.all(
    [...byAccount.entries()].map(async ([accountId, accountRows]) => {
      const research = await listCustomerSiteResearch(accountId)
      await Promise.all(
        accountRows.map(async (row) => {
          if (!isAddressResearchReady(research, row.address, row.siteId || row.facilityKey)) return
          await updateFacility(accountId, row.facilityKey, { preAssessmentStatus: 'done' })
          doneKeys.add(row.key)
        }),
      )
    }),
  )

  if (!doneKeys.size) return rows
  return rows.map((r) => (doneKeys.has(r.key) ? { ...r, preAssessmentStatus: 'done' } : r))
}

export async function runFacilityResearch(accountId, facilityKey) {
  if (!accountId || facilityKey == null || facilityKey === '') {
    throw new Error('accountId and facilityKey are required')
  }

  // Persist Running — survives refresh. Never snap back to Request from here.
  await updateFacility(accountId, facilityKey, { preAssessmentStatus: 'running' })

  try {
    await runFitmentForAccount(accountId)
  } catch (err) {
    console.error('[research] Fitment step failed (status stays running):', err)
  }

  // Promote this facility only if signals + context are already present.
  const facilities = await listFacilities(accountId)
  const target = facilities.find((f) => String(f.key) === String(facilityKey))
  if (target) {
    await promoteRunningFacilities(accountId, [
      {
        ...target,
        facilityKey: target.key,
        preAssessmentStatus: 'running',
      },
    ])
  }
}

import { addressesMatch } from '../utils/addresses.js'
import { getTeamSolutions } from './solution.js'
import { DEFAULT_SOLUTION_KEY } from '../lib/solutionKeyedData.js'
import {
  getAccountLevelInsightsFromRows,
  getAccountLevelSignalsFromRows,
  getFacilityLevelInsightsFromResearch,
  getFacilityLevelSignalRowsFromResearch,
  getTeamAccountResearch,
  listTeamResearch,
} from './teamResearch.js'
import { listFacilities } from './facilities.js'

async function solutionReadOptions(solutionKey) {
  const { solutions } = await getTeamSolutions()
  const keys = (solutions || []).map((s) => String(s.key))
  const labels = Object.fromEntries(
    (solutions || []).map((s, i) => [String(s.key), `Solution ${i + 1}`]),
  )
  return { solutionKey, solutionKeys: keys, solutionLabels: labels }
}

function withStableRowKeys(rows) {
  return (rows || []).map((row, index) => ({
    ...row,
    key: row.key ?? `${row.solutionKey || DEFAULT_SOLUTION_KEY}-${row.signal || row.field || index}`,
  }))
}

function groupFacilitySignalRows(scopedRows) {
  const byFacility = new Map()
  for (const row of scopedRows) {
    const facility = row.facility || 'Unknown'
    if (!byFacility.has(facility)) {
      byFacility.set(facility, {
        facility,
        siteId: row.siteId || null,
        rows: [],
      })
    }
    const group = byFacility.get(facility)
    if (!group.siteId && row.siteId) group.siteId = row.siteId
    group.rows.push({
      ...row,
      key: String(row.key ?? `${facility}-${row.signal}-${row.solutionKey || ''}`),
      facility,
    })
  }
  return [...byFacility.values()].filter((group) => group.rows.length > 0)
}

function scopeFacilityRows(rows, { siteId, facilityAddress }) {
  if (siteId) {
    return rows.filter((row) => String(row.siteId) === String(siteId))
  }
  if (facilityAddress) {
    return rows.filter((row) => row.facility && addressesMatch(row.facility, facilityAddress))
  }
  return rows
}

/** Signals tab — risk / cost of not automating (account level), scoped to a team solution. */
export async function listAccountLevelSignals(accountId, { solutionKey } = {}) {
  const accountRow = await getTeamAccountResearch(accountId)
  if (!accountRow) return []

  const opts =
    solutionKey != null && solutionKey !== ''
      ? { ...(await solutionReadOptions(solutionKey)), solutionKey }
      : {}

  return withStableRowKeys(getAccountLevelSignalsFromRows([accountRow], opts))
}

export async function listFacilityLevelSignalRows(accountId, { solutionKey } = {}) {
  const [rows, opts] = await Promise.all([
    listTeamResearch(accountId),
    solutionReadOptions(solutionKey),
  ])
  return getFacilityLevelSignalRowsFromResearch(rows, { ...opts, solutionKey })
}

/** True when at least one facility_level_signals row matches this address. */
export function facilityHasSiteSignals(address, signalRows) {
  if (!address || !signalRows?.length) return false
  return signalRows.some((row) => row.facility && addressesMatch(address, row.facility))
}

export async function listFacilityLevelSignals(
  accountId,
  { inCohortOnly = true, solutionKey, projectId, siteId, facilityAddress } = {},
) {
  const signalRows = await listFacilityLevelSignalRows(accountId, { solutionKey })

  if (siteId || facilityAddress) {
    return groupFacilitySignalRows(scopeFacilityRows(signalRows, { siteId, facilityAddress }))
  }

  if (inCohortOnly) {
    const facilities = await listFacilities(accountId, { projectId })
    const targets = facilities.filter((f) => f.inCohort)
    if (!targets.length) return []

    return targets
      .map((facility) => ({
        facility: facility.address,
        siteId: facility.siteId || facility.facilityKey || null,
        rows: signalRows
          .filter((row) => row.facility && addressesMatch(facility.address, row.facility))
          .map((row) => ({
            ...row,
            key: String(row.key ?? `${facility.address}-${row.signal}-${row.solutionKey || ''}`),
            facility: facility.address,
            siteId: facility.siteId || facility.facilityKey || null,
          })),
      }))
      .filter((group) => group.rows.length > 0)
  }

  return groupFacilitySignalRows(signalRows)
}

/** Insights tab — value / description / confidence (account level), scoped to a team solution. */
export async function listAccountLevelInsights(accountId, { solutionKey } = {}) {
  const accountRow = await getTeamAccountResearch(accountId)
  if (!accountRow) return []

  const opts =
    solutionKey != null && solutionKey !== ''
      ? { ...(await solutionReadOptions(solutionKey)), solutionKey }
      : {}

  return withStableRowKeys(getAccountLevelInsightsFromRows([accountRow], opts))
}

export async function listFacilityLevelInsights(
  accountId,
  { inCohortOnly = true, solutionKey, projectId, siteId, facilityAddress } = {},
) {
  const [rows, facilities, opts] = await Promise.all([
    listTeamResearch(accountId),
    inCohortOnly && !siteId && !facilityAddress
      ? listFacilities(accountId, { projectId })
      : Promise.resolve(null),
    solutionReadOptions(solutionKey),
  ])
  let insights = getFacilityLevelInsightsFromResearch(rows, { ...opts, solutionKey })

  if (siteId || facilityAddress) {
    insights = scopeFacilityRows(insights, { siteId, facilityAddress })
  } else if (inCohortOnly) {
    const targets = (facilities || []).filter((f) => f.inCohort)
    if (!targets.length) return []
    insights = insights.filter((row) =>
      targets.some((facility) => addressesMatch(facility.address, row.facility)),
    )
  }

  return withStableRowKeys(insights)
}

import { addressesMatch } from '../utils/addresses.js'
import {
  getAccountLevelInsightsFromRows,
  getAccountLevelSignalsFromRows,
  getFacilityLevelInsightsFromResearch,
  getFacilityLevelSignalRowsFromResearch,
  listCustomerSiteResearch,
} from './customerSitesResearch.js'
import { listFacilities } from './facilities.js'

/** Signals tab — risk / cost of not automating (account level). */
export async function listAccountLevelSignals(accountId) {
  const rows = await listCustomerSiteResearch(accountId)
  return getAccountLevelSignalsFromRows(rows)
}

/**
 * Flat facility_level_signals rows from Supabase (all sites).
 */
export async function listFacilityLevelSignalRows(accountId) {
  const rows = await listCustomerSiteResearch(accountId)
  return getFacilityLevelSignalRowsFromResearch(rows)
}

/** True when at least one facility_level_signals row matches this address. */
export function facilityHasSiteSignals(address, signalRows) {
  if (!address || !signalRows?.length) return false
  return signalRows.some((row) => row.facility && addressesMatch(address, row.facility))
}

/**
 * Signals tab for facilities — risk/cost rows scoped to each site (like insights).
 * Returns [{ facility, rows: [...] }] for team facilities that have signals.
 */
export async function listFacilityLevelSignals(accountId, { inCohortOnly = true } = {}) {
  const [signals, facilities] = await Promise.all([
    listFacilityLevelSignalRows(accountId),
    listFacilities(accountId),
  ])
  const targets = inCohortOnly ? facilities.filter((f) => f.inCohort) : facilities
  const scoped = targets.length ? targets : facilities

  return scoped
    .map((facility) => ({
      facility: facility.address,
      rows: signals
        .filter((row) => row.facility && addressesMatch(facility.address, row.facility))
        .map((row) => ({
          ...row,
          key: String(row.key ?? `${facility.address}-${row.signal}`),
          facility: facility.address,
        })),
    }))
    .filter((group) => group.rows.length > 0)
}

/** Insights tab — value / description / confidence (account level). */
export async function listAccountLevelInsights(accountId) {
  const rows = await listCustomerSiteResearch(accountId)
  return getAccountLevelInsightsFromRows(rows)
}

/**
 * Insights tab for facilities — value / description rows for team sites.
 */
export async function listFacilityLevelInsights(accountId, { inCohortOnly = true } = {}) {
  const [rows, facilities] = await Promise.all([
    listCustomerSiteResearch(accountId),
    inCohortOnly ? listFacilities(accountId) : Promise.resolve(null),
  ])
  const insights = getFacilityLevelInsightsFromResearch(rows)
  if (!inCohortOnly) return insights

  const scoped = (facilities || []).filter((f) => f.inCohort)
  const targets = scoped.length ? scoped : facilities || []
  if (!targets.length) return []

  return insights.filter((row) =>
    targets.some((facility) => addressesMatch(facility.address, row.facility)),
  )
}

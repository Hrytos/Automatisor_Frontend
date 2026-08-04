import { supabase } from '../lib/supabaseClient.js'
import { unwrapFacilities } from './facilities.js'
import { addressesMatch } from '../utils/addresses.js'
import {
  getAccountLevelInsightsFromRows,
  getAccountLevelSignalsFromRows,
  getFacilityLevelInsightsFromResearch,
  getFacilityLevelSignalRowsFromResearch,
  listCustomerSiteResearch,
} from './customerSitesResearch.js'

const TABLE = 'ABM_poc'

async function loadAbmFacilities(accountId) {
  const { data, error } = await supabase.from(TABLE).select('facilities').eq('id', accountId).single()
  if (error) throw error
  return unwrapFacilities(data.facilities).list
}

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
 * Returns [{ facility, rows: [...] }] for cohort facilities that have signals.
 */
export async function listFacilityLevelSignals(accountId, { inCohortOnly = true } = {}) {
  const [signals, facilities] = await Promise.all([
    listFacilityLevelSignalRows(accountId),
    loadAbmFacilities(accountId),
  ])
  const targets = inCohortOnly ? facilities.filter((f) => f.inCohort) : facilities

  return targets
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
 * Insights tab for facilities — value / description rows for cohort sites.
 */
export async function listFacilityLevelInsights(accountId, { inCohortOnly = true } = {}) {
  const [rows, facilities] = await Promise.all([
    listCustomerSiteResearch(accountId),
    inCohortOnly ? loadAbmFacilities(accountId) : Promise.resolve(null),
  ])
  const insights = getFacilityLevelInsightsFromResearch(rows)
  if (!inCohortOnly) return insights

  const cohortFacilities = (facilities || []).filter((f) => f.inCohort)
  if (!cohortFacilities.length) return []

  return insights.filter((row) =>
    cohortFacilities.some((facility) => addressesMatch(facility.address, row.facility)),
  )
}

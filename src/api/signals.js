import { supabase } from '../lib/supabaseClient.js'
import { unwrapFacilities } from './facilities.js'
import { addressesMatch } from '../utils/addresses.js'

const TABLE = 'ABM_poc'

function asList(raw, nestedKey) {
  if (Array.isArray(raw)) return raw
  if (raw && typeof raw === 'object' && Array.isArray(raw[nestedKey])) return raw[nestedKey]
  return []
}

/** Signals tab — risk / cost of not automating (account level). */
export async function listAccountLevelSignals(accountId) {
  const { data, error } = await supabase.from(TABLE).select('account_level_signals').eq('id', accountId).single()
  if (error) throw error
  return asList(data.account_level_signals, 'signals')
}

/**
 * Flat facility_level_signals rows from Supabase (all sites).
 */
export async function listFacilityLevelSignalRows(accountId) {
  const { data, error } = await supabase
    .from(TABLE)
    .select('facility_level_signals')
    .eq('id', accountId)
    .single()
  if (error) throw error
  return asList(data.facility_level_signals, 'signals')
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
  const { data, error } = await supabase
    .from(TABLE)
    .select('facility_level_signals, facilities')
    .eq('id', accountId)
    .single()
  if (error) throw error

  const signals = asList(data.facility_level_signals, 'signals')
  const facilities = unwrapFacilities(data.facilities).list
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
  const { data, error } = await supabase.from(TABLE).select('account_level_insights').eq('id', accountId).single()
  if (error) throw error
  return asList(data.account_level_insights, 'insights')
}

/**
 * Insights tab for facilities — value / description rows for cohort sites.
 */
export async function listFacilityLevelInsights(accountId, { inCohortOnly = true } = {}) {
  const { data, error } = await supabase
    .from(TABLE)
    .select('facility_level_insights, facilities')
    .eq('id', accountId)
    .single()
  if (error) throw error

  const insights = asList(data.facility_level_insights, 'insights')
  if (!inCohortOnly) return insights

  const cohortFacilities = unwrapFacilities(data.facilities).list.filter((f) => f.inCohort)
  if (!cohortFacilities.length) return []

  return insights.filter((row) =>
    cohortFacilities.some((facility) => addressesMatch(facility.address, row.facility)),
  )
}

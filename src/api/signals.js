import { supabase } from '../lib/supabaseClient.js'
import { unwrapFacilities } from './facilities.js'
import { addressesMatch } from '../utils/addresses.js'

const TABLE = 'ABM_poc'

function asList(raw, nestedKey) {
  if (Array.isArray(raw)) return raw
  if (raw && typeof raw === 'object' && Array.isArray(raw[nestedKey])) return raw[nestedKey]
  return []
}

export async function listAccountLevelSignals(accountId) {
  const { data, error } = await supabase.from(TABLE).select('account_level_signals').eq('id', accountId).single()
  if (error) throw error
  return asList(data.account_level_signals, 'signals')
}

/**
 * Facility-level signals. When `inCohortOnly` is true (default), only returns
 * signals for facilities currently added to the cohort.
 */
export async function listFacilityLevelSignals(accountId, { inCohortOnly = true } = {}) {
  const { data, error } = await supabase
    .from(TABLE)
    .select('facility_level_signals, facilities')
    .eq('id', accountId)
    .single()
  if (error) throw error

  const signals = asList(data.facility_level_signals, 'signals')
  if (!inCohortOnly) return signals

  const cohortFacilities = unwrapFacilities(data.facilities).list.filter((f) => f.inCohort)
  if (!cohortFacilities.length) return []

  return signals.filter((signal) =>
    cohortFacilities.some((facility) => addressesMatch(facility.address, signal.facility)),
  )
}

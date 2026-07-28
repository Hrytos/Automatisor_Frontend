import { supabase } from '../lib/supabaseClient.js'

const TABLE = 'ABM_poc'

/**
 * DB may store facilities as either:
 *   - a flat array: [{ key, address, ... }, ...]
 *   - a wrapped object: { company, facilities: [...] }
 */
export function unwrapFacilities(raw) {
  if (Array.isArray(raw)) return { wrapper: null, list: raw }
  if (raw && typeof raw === 'object' && Array.isArray(raw.facilities)) {
    return { wrapper: raw, list: raw.facilities }
  }
  return { wrapper: null, list: [] }
}

function wrapFacilities(wrapper, list) {
  if (wrapper) return { ...wrapper, facilities: list }
  return list
}

export async function listFacilities(accountId) {
  const { data, error } = await supabase.from(TABLE).select('facilities').eq('id', accountId).single()
  if (error) throw error
  return unwrapFacilities(data.facilities).list
}

export async function updateFacility(accountId, facilityKey, patch) {
  const { data, error } = await supabase.from(TABLE).select('facilities').eq('id', accountId).single()
  if (error) throw error
  const { wrapper, list } = unwrapFacilities(data.facilities)
  const updated = list.map((f) => (f.key === facilityKey ? { ...f, ...patch } : f))
  const { error: updateError } = await supabase
    .from(TABLE)
    .update({ facilities: wrapFacilities(wrapper, updated) })
    .eq('id', accountId)
  if (updateError) throw updateError
}

/** Clear every facility's cohort flag (workflow default: none selected). */
export async function clearFacilityCohort(accountId) {
  const { data, error } = await supabase.from(TABLE).select('facilities').eq('id', accountId).single()
  if (error) throw error
  const { wrapper, list } = unwrapFacilities(data.facilities)
  const updated = list.map((f) => ({ ...f, inCohort: false }))
  const { error: updateError } = await supabase
    .from(TABLE)
    .update({ facilities: wrapFacilities(wrapper, updated) })
    .eq('id', accountId)
  if (updateError) throw updateError
  return updated
}

/**
 * Write fitment + preAssessmentStatus for multiple facilities in one DB round-trip.
 * fitmentsByKey: { [facilityKey]: { fitment: 'Yes'|'No'|'Maybe', preAssessmentStatus: 'done' } }
 */
export async function applyFacilityFitments(accountId, fitmentsByKey) {
  const { data, error } = await supabase.from(TABLE).select('facilities').eq('id', accountId).single()
  if (error) throw error
  const { wrapper, list } = unwrapFacilities(data.facilities)
  const updated = list.map((f) => {
    const patch = fitmentsByKey[f.key]
    return patch ? { ...f, ...patch } : f
  })
  const { error: updateError } = await supabase
    .from(TABLE)
    .update({ facilities: wrapFacilities(wrapper, updated) })
    .eq('id', accountId)
  if (updateError) throw updateError
}

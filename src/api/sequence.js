import { supabase } from '../lib/supabaseClient.js'

const TABLE = 'ABM_poc'

/**
 * DB may store campaign_sequence as either:
 *   - a flat array: [{ key, type, ... }, ...]
 *   - a wrapped object: { company, sequence|campaign_sequence: [...] }
 */
function unwrapSequence(raw) {
  if (Array.isArray(raw)) return { wrapper: null, list: raw }
  if (raw && typeof raw === 'object') {
    if (Array.isArray(raw.sequence)) return { wrapper: raw, list: raw.sequence, nestedKey: 'sequence' }
    if (Array.isArray(raw.campaign_sequence)) {
      return { wrapper: raw, list: raw.campaign_sequence, nestedKey: 'campaign_sequence' }
    }
  }
  return { wrapper: null, list: [], nestedKey: null }
}

function wrapSequence(wrapper, nestedKey, list) {
  if (wrapper && nestedKey) return { ...wrapper, [nestedKey]: list }
  return list
}

export async function listCampaignSequence(accountId) {
  const { data, error } = await supabase.from(TABLE).select('campaign_sequence').eq('id', accountId).single()
  if (error) throw error
  return unwrapSequence(data.campaign_sequence).list
}

export async function updateSequenceDays(accountId, sequenceKey, days) {
  const { data, error } = await supabase.from(TABLE).select('campaign_sequence').eq('id', accountId).single()
  if (error) throw error
  const { wrapper, list, nestedKey } = unwrapSequence(data.campaign_sequence)
  const updated = list.map((n) => (n.key === sequenceKey ? { ...n, days } : n))
  const { error: updateError } = await supabase
    .from(TABLE)
    .update({ campaign_sequence: wrapSequence(wrapper, nestedKey, updated) })
    .eq('id', accountId)
  if (updateError) throw updateError
}

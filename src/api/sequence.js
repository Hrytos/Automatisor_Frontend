import { supabase } from '../lib/supabaseClient.js'

const TABLE = 'ABM_poc'

/**
 * DB may store campaign_sequence as:
 *   - a flat array: [{ key, type, ... }, ...]
 *   - { company, sequence|campaign_sequence: [...] }
 *   - { default: [...], campaigns: [{ department, seniority, sequence: [...] }, ...] }
 */
function unwrapSequence(raw) {
  if (Array.isArray(raw)) return { kind: 'flat', wrapper: null, list: raw, nestedKey: null }
  if (raw && typeof raw === 'object') {
    if (Array.isArray(raw.default) || Array.isArray(raw.campaigns)) {
      return {
        kind: 'bundle',
        wrapper: raw,
        list: Array.isArray(raw.default) ? raw.default : [],
        nestedKey: 'default',
      }
    }
    if (Array.isArray(raw.sequence)) {
      return { kind: 'wrapped', wrapper: raw, list: raw.sequence, nestedKey: 'sequence' }
    }
    if (Array.isArray(raw.campaign_sequence)) {
      return { kind: 'wrapped', wrapper: raw, list: raw.campaign_sequence, nestedKey: 'campaign_sequence' }
    }
  }
  return { kind: 'empty', wrapper: null, list: [], nestedKey: null }
}

function pickSequence(unwrapped, department, seniority) {
  if (unwrapped.kind === 'bundle' && department && seniority) {
    const match = (unwrapped.wrapper.campaigns ?? []).find(
      (c) => c.department === department && c.seniority === seniority,
    )
    if (match && Array.isArray(match.sequence)) {
      return { list: match.sequence, campaignKey: match.key ?? null }
    }
  }
  return { list: unwrapped.list, campaignKey: null }
}

function wrapSequence(unwrapped, list, campaignKey) {
  const { kind, wrapper, nestedKey } = unwrapped
  if (kind === 'bundle' && wrapper) {
    if (campaignKey) {
      return {
        ...wrapper,
        campaigns: (wrapper.campaigns ?? []).map((c) =>
          (c.key ?? null) === campaignKey ? { ...c, sequence: list } : c,
        ),
      }
    }
    return { ...wrapper, default: list }
  }
  if (wrapper && nestedKey) return { ...wrapper, [nestedKey]: list }
  return list
}

export async function listCampaignSequence(accountId, { department, seniority } = {}) {
  const { data, error } = await supabase.from(TABLE).select('campaign_sequence').eq('id', accountId).single()
  if (error) throw error
  const unwrapped = unwrapSequence(data.campaign_sequence)
  return pickSequence(unwrapped, department, seniority).list
}

export async function updateSequenceDays(accountId, sequenceKey, days, { department, seniority } = {}) {
  const { data, error } = await supabase.from(TABLE).select('campaign_sequence').eq('id', accountId).single()
  if (error) throw error
  const unwrapped = unwrapSequence(data.campaign_sequence)
  const { list, campaignKey } = pickSequence(unwrapped, department, seniority)
  const updated = list.map((n) => (n.key === sequenceKey ? { ...n, days } : n))
  const { error: updateError } = await supabase
    .from(TABLE)
    .update({ campaign_sequence: wrapSequence(unwrapped, updated, campaignKey) })
    .eq('id', accountId)
  if (updateError) throw updateError
}

/** Replace campaign_sequence with a { default, campaigns[] } bundle. */
export async function setCampaignSequenceBundle(accountId, bundle) {
  const { error } = await supabase.from(TABLE).update({ campaign_sequence: bundle }).eq('id', accountId)
  if (error) throw error
}

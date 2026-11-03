import { getCampaignForProjectAccount, patchCampaignForProjectAccount } from './campaigns.js'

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

/** Pick sequence nodes from an in-memory campaign_sequence bundle (no fetch). */
export function pickCampaignSequenceFromBundle(campaignSequence, { department, seniority } = {}) {
  const unwrapped = unwrapSequence(campaignSequence)
  return pickSequence(unwrapped, department, seniority).list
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

export async function listCampaignSequence(projectId, accountId, { department, seniority } = {}) {
  if (!projectId || !accountId) return []
  const campaign = await getCampaignForProjectAccount(projectId, accountId)
  const unwrapped = unwrapSequence(campaign.campaignSequence)
  return pickSequence(unwrapped, department, seniority).list
}

export async function updateSequenceDays(
  projectId,
  accountId,
  sequenceKey,
  days,
  { department, seniority } = {},
) {
  const campaign = await getCampaignForProjectAccount(projectId, accountId)
  const unwrapped = unwrapSequence(campaign.campaignSequence)
  const { list, campaignKey } = pickSequence(unwrapped, department, seniority)
  const updated = list.map((n) => (n.key === sequenceKey ? { ...n, days } : n))
  await patchCampaignForProjectAccount(projectId, accountId, {
    campaign_sequence: wrapSequence(unwrapped, updated, campaignKey),
  })
}

export async function updateSequenceEmail(
  projectId,
  accountId,
  sequenceKey,
  { subject, body },
  { department, seniority } = {},
) {
  const campaign = await getCampaignForProjectAccount(projectId, accountId)
  const unwrapped = unwrapSequence(campaign.campaignSequence)
  const { list, campaignKey } = pickSequence(unwrapped, department, seniority)
  const updated = list.map((n) => {
    if (n.key !== sequenceKey || n.type !== 'email') return n
    return {
      ...n,
      subject: String(subject ?? n.subject ?? '').trim(),
      body: String(body ?? n.body ?? ''),
    }
  })
  await patchCampaignForProjectAccount(projectId, accountId, {
    campaign_sequence: wrapSequence(unwrapped, updated, campaignKey),
  })
}

/** Replace campaign_sequence with a { default, campaigns[] } bundle. */
export async function setCampaignSequenceBundle(projectId, accountId, bundle, options = {}) {
  await patchCampaignForProjectAccount(projectId, accountId, { campaign_sequence: bundle }, options)
}

import { supabase } from '../lib/supabaseClient.js'

const TABLE = 'ABM_poc'

/**
 * campaign_sequence shapes supported:
 * 1) Legacy flat array of email/wait nodes → treated as `default` template
 * 2) { default: [...nodes], campaigns: [...segment campaigns] }
 *
 * Each created campaign (per department + seniority) stores its own sequence snapshot.
 */

function isNodeArray(value) {
  return Array.isArray(value) && (value.length === 0 || value[0]?.type === 'email' || value[0]?.type === 'wait')
}

export function normalizeCampaignSequence(raw) {
  if (!raw) return { default: [], campaigns: [] }
  if (isNodeArray(raw)) return { default: raw, campaigns: [] }
  if (typeof raw === 'object') {
    return {
      default: isNodeArray(raw.default) ? raw.default : [],
      campaigns: Array.isArray(raw.campaigns) ? raw.campaigns : [],
    }
  }
  return { default: [], campaigns: [] }
}

function segmentKey(department, seniority) {
  return `${department}::${seniority}`
}

async function readNormalized(accountId) {
  const { data, error } = await supabase.from(TABLE).select('campaign_sequence').eq('id', accountId).single()
  if (error) throw error
  return normalizeCampaignSequence(data.campaign_sequence)
}

async function writeNormalized(accountId, normalized) {
  const { error } = await supabase.from(TABLE).update({ campaign_sequence: normalized }).eq('id', accountId)
  if (error) throw error
}

/** Default/shared sequence template used when building a new campaign. */
export async function listCampaignSequence(accountId) {
  const { default: sequence } = await readNormalized(accountId)
  return sequence
}

/** Created campaigns stored inside campaign_sequence.campaigns */
export async function listCreatedCampaigns(accountId) {
  const { campaigns } = await readNormalized(accountId)
  return campaigns
}

/** Sequence for a department + seniority (created campaign), or null if none. */
export async function getSequenceForSegment(accountId, department, seniority) {
  const { campaigns, default: fallback } = await readNormalized(accountId)
  const match = campaigns.find((c) => c.department === department && c.seniority === seniority)
  return match ? match.sequence ?? [] : fallback
}

export async function updateSequenceDays(accountId, sequenceKey, days) {
  const normalized = await readNormalized(accountId)
  normalized.default = normalized.default.map((n) => (n.key === sequenceKey ? { ...n, days } : n))
  await writeNormalized(accountId, normalized)
}

/**
 * Create (or replace) a campaign for department + seniority inside campaign_sequence.
 * Uses the current default sequence as the snapshot unless `sequence` is passed.
 */
export async function createAccountCampaign(accountId, campaign) {
  const normalized = await readNormalized(accountId)
  const sequence = campaign.sequence ?? normalized.default
  const recipients = campaign.recipients ?? []

  const entry = {
    key: segmentKey(campaign.department, campaign.seniority),
    name: `${campaign.department} · ${campaign.seniority}`,
    department: campaign.department,
    seniority: campaign.seniority,
    status: 'Created',
    createdAt: new Date().toISOString(),
    recipientCount: recipients.length,
    recipients: recipients.map((p) => ({
      key: p.key,
      name: p.name,
      email: p.email || '',
      designation: p.designation || '',
      department: p.department,
      seniority: p.seniority,
    })),
    emailCount: sequence.filter((n) => n.type === 'email').length,
    totalDays: sequence.filter((n) => n.type === 'wait').reduce((sum, n) => sum + (n.days ?? 0), 0),
    strategy: campaign.strategy || '',
    sequence,
  }

  const others = normalized.campaigns.filter(
    (c) => !(c.department === campaign.department && c.seniority === campaign.seniority),
  )
  normalized.campaigns = [...others, entry]
  await writeNormalized(accountId, normalized)
  return entry
}

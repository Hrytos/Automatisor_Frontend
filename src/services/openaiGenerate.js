import { supabase } from '../lib/supabaseClient.js'
import { listAccountLevelSignals, listFacilityLevelSignals } from '../api/signals.js'
import { setMessagingContent } from '../api/messaging.js'
import { setCampaignSequenceBundle } from '../api/sequence.js'
import { getCampaignForProject } from '../api/campaigns.js'
import { listProjectPeople } from '../api/people.js'
import { DEPARTMENTS, SENIORITIES, allDepartmentSeniorityPairs } from '../constants/campaign.js'
import formulateMessagingPrompt from '../prompts/formulate-messaging.md?raw'
import createCampaignPrompt from '../prompts/create-campaign.md?raw'

const MODEL = 'gpt-4o-mini'
// Campaign sequence generation benefits from stronger reasoning (no duplicate
// phrasing across seniorities, reliable literal CTA, sticking to `max` emails).
const CAMPAIGN_MODEL = 'gpt-5-mini'
// GPT-5/o-series reasoning models reject an explicit temperature (only default=1 is allowed).
const REASONING_MODELS = /^(gpt-5|o1|o3|o4)/i

function getApiKey() {
  const key = import.meta.env.VITE_OPENAI_API_KEY
  if (!key) {
    throw new Error('Missing VITE_OPENAI_API_KEY in .env.local (restart Vite after adding it)')
  }
  return key
}

async function chatJson(system, user, model = MODEL) {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${getApiKey()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      ...(REASONING_MODELS.test(model) ? {} : { temperature: 0.4 }),
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    }),
  })
  const payload = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(payload?.error?.message || `OpenAI request failed (${res.status})`)
  }
  const text = payload?.choices?.[0]?.message?.content
  if (!text) throw new Error('OpenAI returned an empty response')
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('OpenAI returned invalid JSON')
  }
}

function normalizeRelevantSignal(row) {
  const scope = row.scope === 'Site' || row.facility ? 'Site' : 'Account'
  return {
    signal: String(row.signal || '').trim(),
    scope,
    risk: String(row.risk || 'Medium').trim(),
    description: String(row.description || '').trim(),
    costOfNotAutomating: String(row.costOfNotAutomating || '').trim(),
    confidence: String(row.confidence || 'Medium').trim(),
  }
}

function normalizeMessaging(raw) {
  const out = {}
  for (const department of DEPARTMENTS) {
    const block = raw?.[department] || raw?.departments?.[department] || {}
    const strategy = String(block.strategy || '').trim()
    const relevantSignals = (Array.isArray(block.relevantSignals) ? block.relevantSignals : [])
      .map(normalizeRelevantSignal)
      .filter((s) => s.signal && s.description)
    if (!strategy || relevantSignals.length === 0) {
      throw new Error(`Messaging incomplete for ${department}`)
    }
    out[department] = { relevantSignals, strategy }
  }
  return out
}

const EMAIL_SIGNATURE = 'Best Regards,\n[Your Name]'

/** Force 1:1 merge-field greeting + fixed closing signature (exactly once). */
function ensureFirstNameMergeField(body) {
  let text = String(body || '').trim()
  if (!text) return `Hi {{first_name}},\n\n${EMAIL_SIGNATURE}`

  // Replace common greetings that used real names (Hi Jason,, Hello Maria and Tom,, etc.)
  text = text.replace(
    /^(hi|hello|dear|hey)\s+(?!\{\{first_name\}\})[^,\n]+,/i,
    'Hi {{first_name}},',
  )

  if (!/\{\{\s*first_name\s*\}\}/i.test(text)) {
    text = `Hi {{first_name}},\n\n${text}`
  } else {
    // Normalize token spelling / spacing
    text = text.replace(/\{\{\s*first_name\s*\}\}/gi, '{{first_name}}')
  }

  // Always strip any trailing sign-off (and our exact signature) so we never double it
  text = text
    .replace(/\n*best\s*regards,?\s*\n\s*\[your name\]\s*$/i, '')
    .replace(
      /\n*(best\s*regards|kind\s*regards|regards|sincerely|thanks|thank you|cheers)[,!]?\s*(\n[^\n]*){0,2}\s*$/i,
      '',
    )
    .trimEnd()

  return `${text}\n\n${EMAIL_SIGNATURE}`
}

/** Coerce model quirks into a step array, or null if unusable. */
function coerceSequenceSteps(raw) {
  let value = raw
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return null
    }
  }
  if (Array.isArray(value)) return value.length > 0 ? value : null
  if (!value || typeof value !== 'object') return null

  // { steps|sequence|emails|nodes: [...] }
  for (const key of ['steps', 'sequence', 'emails', 'nodes', 'touchpoints']) {
    if (Array.isArray(value[key]) && value[key].length > 0) return value[key]
  }

  // { "email-1": {...}, "wait-1": {...} } or numeric keys
  const entries = Object.entries(value).filter(([, v]) => v && typeof v === 'object')
  if (entries.length === 0) return null
  const looksLikeSteps = entries.every(
    ([, v]) => v.type === 'email' || v.type === 'wait' || v.subject != null || v.body != null || v.days != null,
  )
  if (!looksLikeSteps) return null

  return entries
    .sort(([a], [b]) => {
      const num = (k) => {
        const m = String(k).match(/(\d+)/)
        return m ? Number(m[1]) : 0
      }
      const na = num(a)
      const nb = num(b)
      if (na !== nb) return na - nb
      // email before wait at same index
      const rank = (k) => (/wait/i.test(k) ? 1 : 0)
      return rank(a) - rank(b)
    })
    .map(([key, step]) => ({ key, ...step }))
}

function hasUsableSequence(campaign) {
  return coerceSequenceSteps(campaign?.sequence) != null
}

function normalizeSequenceSelection(raw) {
  const minRaw = Number(raw?.min)
  const maxRaw = Number(raw?.max)
  let min = Number.isFinite(minRaw) ? Math.round(minRaw) : 3
  let max = Number.isFinite(maxRaw) ? Math.round(maxRaw) : 5
  min = Math.min(10, Math.max(3, min))
  max = Math.min(10, Math.max(3, max))
  if (max < min) max = min
  return { min, max }
}

function countEmailSteps(steps) {
  return (steps || []).filter((n) => n.type === 'email').length
}

/** Normalize steps and trim to max. Returns null if unusable or under min. */
function tryNormalizeSequence(nodes, prefix, sequenceSelection = { min: 3, max: 5 }) {
  const { min, max } = normalizeSequenceSelection(sequenceSelection)
  const steps = coerceSequenceSteps(nodes)
  if (!steps) return null

  let normalized = steps.map((node, i) => {
    const type = node.type === 'wait' ? 'wait' : 'email'
    if (type === 'wait') {
      return {
        key: node.key || `wait-${prefix}-${i}`,
        type: 'wait',
        days: Math.max(1, Number(node.days) || 2),
      }
    }
    return {
      key: node.key || `email-${prefix}-${i}`,
      type: 'email',
      subject: String(node.subject || 'Follow up').trim(),
      body: ensureFirstNameMergeField(node.body || `Hi {{first_name}},\n\n${EMAIL_SIGNATURE}`),
    }
  })

  if (!normalized.some((n) => n.type === 'email')) return null

  while (normalized.length && normalized[normalized.length - 1].type === 'wait') {
    normalized = normalized.slice(0, -1)
  }

  const emailIndexes = normalized
    .map((n, i) => (n.type === 'email' ? i : -1))
    .filter((i) => i >= 0)

  if (emailIndexes.length > max) {
    const keepThrough = emailIndexes[max - 1]
    normalized = normalized.slice(0, keepThrough + 1)
    while (normalized.length && normalized[normalized.length - 1].type === 'wait') {
      normalized = normalized.slice(0, -1)
    }
  }

  const emailCount = countEmailSteps(normalized)
  if (emailCount < min || emailCount > max) return null
  return normalized
}

function normalizeSequence(nodes, prefix, sequenceSelection = { min: 3, max: 5 }) {
  const { min, max } = normalizeSequenceSelection(sequenceSelection)
  const normalized = tryNormalizeSequence(nodes, prefix, { min, max })
  if (!normalized) {
    throw new Error(
      `Sequence for ${prefix} is missing or outside ${min}-${max} emails. Try Create Campaign again.`,
    )
  }
  return normalized
}

function sequenceFitsSelection(campaign, sequenceSelection) {
  if (!hasUsableSequence(campaign)) return false
  return tryNormalizeSequence(campaign.sequence, 'fit-check', sequenceSelection) != null
}

function extractCampaignList(parsed) {
  if (Array.isArray(parsed?.campaigns)) return parsed.campaigns
  if (Array.isArray(parsed)) return parsed
  if (parsed && typeof parsed === 'object') {
    const values = Object.values(parsed)
    if (values.every((v) => v && typeof v === 'object' && (v.sequence || v.seniority))) {
      return values.map((v, i) => ({
        ...v,
        seniority: v.seniority || Object.keys(parsed)[i],
      }))
    }
  }
  return []
}

function seniorityMatches(campaign, seniority) {
  const compact = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '')
  const target = compact(seniority)
  if (!target) return false
  if (String(campaign?.seniority || '') === seniority) return true
  if (compact(campaign?.seniority) === target) return true
  if (compact(campaign?.name).includes(target)) return true
  return false
}

function findCampaignForSeniority(list, seniority, sequenceSelection = null) {
  const matches = (list || []).filter((c) => seniorityMatches(c, seniority))
  if (sequenceSelection) {
    return (
      matches.find((c) => sequenceFitsSelection(c, sequenceSelection)) ||
      matches.find((c) => hasUsableSequence(c)) ||
      matches[0] ||
      null
    )
  }
  return matches.find((c) => hasUsableSequence(c)) || matches[0] || null
}

async function generateSequencesForDepartment({
  accountName,
  goal,
  department,
  messaging,
  seniorities,
  recipientsBySeniority,
  sequenceSelection,
  forceExactEmailCount = null,
}) {
  const selection = normalizeSequenceSelection(sequenceSelection)
  const emailCountRule =
    forceExactEmailCount != null
      ? `CRITICAL: Each sequence MUST contain exactly ${forceExactEmailCount} email steps (type "email"). Wait steps do not count. Do not return fewer than ${forceExactEmailCount}. The goal outcome must be explicit in every email, not just the final one; do not replace it with generic stand-ins like conversation, chat, discussion, review, or set that up. Use plain business punctuation: avoid em dashes, en dashes, and ellipses; use commas, full stops, colons, or parentheses instead.`
      : `CRITICAL: Each sequence MUST contain between ${selection.min} and ${selection.max} email steps inclusive (type "email" only; waits do not count). Choose the count for THIS department from how many distinct, grounded angles its messagingStrategy and relevantSignals support — do not pad to reach ${selection.max}, do not stop at ${selection.min} if there is more to say, and do not force every seniority to the same length. The goal outcome must be explicit in every email, not just the final one; do not replace it with generic stand-ins like conversation, chat, discussion, review, or set that up. Use plain business punctuation: avoid em dashes, en dashes, and ellipses; use commas, full stops, colons, or parentheses instead.`

  // Role context only — omit names so the model cannot hardcode greetings.
  const recipientContext = recipientsBySeniority
    .filter((r) => seniorities.includes(r.seniority))
    .map((r) => ({
      seniority: r.seniority,
      recipientCount: r.recipients.length,
      sampleDesignations: [...new Set(r.recipients.map((p) => p.designation).filter(Boolean))].slice(0, 5),
    }))

  const parsed = await chatJson(
    createCampaignPrompt,
    JSON.stringify({
      buyer: accountName,
      seller: 'Cyngn',
      goal,
      sequence_selection: selection,
      department,
      messagingStrategy: messaging.strategy,
      relevantSignals: messaging.relevantSignals,
      seniorities,
      recipientContext,
      requiredSeniorities: seniorities,
      mergeFieldRule:
        'Every email body must start with Hi {{first_name}}, — never use real names; each send is 1:1. Never address the recipient by job title (sampleDesignations are tone-only). No meta lines about the email sequence.',
      note: `Return exactly ${seniorities.length} campaign object(s). seniority must be one of: ${seniorities.join(' | ')}. ${emailCountRule}`,
    }),
    CAMPAIGN_MODEL,
  )
  return extractCampaignList(parsed)
}

async function ensureInRangeSequencesForDepartment({
  accountName,
  goal,
  department,
  messaging,
  recipientsBySeniority,
  sequenceSelection,
}) {
  const selection = normalizeSequenceSelection(sequenceSelection)
  // Repair path for out-of-range output: ask for a mid-range count rather than
  // `max`, so a malformed first attempt doesn't force the longest sequence.
  const targetEmails = Math.round((selection.min + selection.max) / 2)
  const maxAttempts = 6

  let list = await generateSequencesForDepartment({
    accountName,
    goal,
    department,
    messaging,
    seniorities: SENIORITIES,
    recipientsBySeniority,
    sequenceSelection: selection,
  })

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const missing = SENIORITIES.filter(
      (s) => !sequenceFitsSelection(findCampaignForSeniority(list, s, selection), selection),
    )
    if (missing.length === 0) break

    // Single-seniority retries are more reliable than batch retries
    for (const seniority of missing) {
      const retryList = await generateSequencesForDepartment({
        accountName,
        goal,
        department,
        messaging,
        seniorities: [seniority],
        recipientsBySeniority,
        sequenceSelection: selection,
        forceExactEmailCount: targetEmails,
      })
      list = [...retryList, ...list]
    }
  }

  const bySeniority = {}
  for (const seniority of SENIORITIES) {
    const match = findCampaignForSeniority(list, seniority, selection)
    if (!sequenceFitsSelection(match, selection)) {
      throw new Error(
        `Could not generate a ${selection.min}-${selection.max} email sequence for ${department} / ${seniority} after retries. Try Create Campaign again.`,
      )
    }
    bySeniority[seniority] = normalizeSequence(match.sequence, `${department}::${seniority}`, selection)
  }
  return bySeniority
}

/**
 * Formulate per-department messaging from goal + account/facility signals (not insights).
 */
async function loadAccountCampaignContext(accountId, projectId) {
  if (!projectId) throw new Error('Open a cohort to formulate campaign messaging')
  const [{ data: account, error }, campaign] = await Promise.all([
    supabase.from('accounts').select('account_id, company_name').eq('account_id', accountId).single(),
    getCampaignForProject(projectId),
  ])
  if (error) throw error
  return {
    account_name: account?.company_name || '',
    goal: campaign.goal || '',
    messaging_content:
      campaign.messagingContent && typeof campaign.messagingContent === 'object'
        ? campaign.messagingContent
        : {},
    campaign_sequence: campaign.campaignSequence || null,
    sequence_selection: campaign.sequenceSelection || null,
  }
}

export async function formulateMessaging(accountId, { projectId } = {}) {
  const row = await loadAccountCampaignContext(accountId, projectId)
  const goal = String(row.goal || '').trim()
  if (!goal) throw new Error('Add a campaign goal before formulating messaging')

  const [accountSignals, facilityGroups] = await Promise.all([
    listAccountLevelSignals(accountId),
    listFacilityLevelSignals(accountId, { inCohortOnly: true }),
  ])
  const facilitySignals = facilityGroups.flatMap((g) => g.rows || [])

  const systemPrompt = formulateMessagingPrompt.replace('{{DEPARTMENTS}}', DEPARTMENTS.join(', '))

  const parsed = await chatJson(
    systemPrompt,
    JSON.stringify({
      account: row.account_name,
      goal,
      accountLevelSignals: accountSignals,
      facilityLevelSignals: facilitySignals,
      departments: DEPARTMENTS,
    }),
  )

  const messaging = normalizeMessaging(parsed)
  await setMessagingContent(projectId, messaging)
  return messaging
}

/**
 * Create sequences for all department × seniority pairs from messaging_content.
 * Batches by department (4 seniorities per OpenAI call).
 */
export async function createAllCampaigns(accountId, { sequenceSelection, projectId } = {}) {
  const row = await loadAccountCampaignContext(accountId, projectId)

  const selection = normalizeSequenceSelection(sequenceSelection ?? row.sequence_selection)

  const messaging = row.messaging_content && typeof row.messaging_content === 'object' ? row.messaging_content : {}
  for (const department of DEPARTMENTS) {
    if (!messaging[department]?.strategy || !Array.isArray(messaging[department]?.relevantSignals)) {
      throw new Error('Formulate messaging for all departments before creating campaigns')
    }
  }

  const people = projectId ? await listProjectPeople(projectId, accountId) : []
  if (!people.length && projectId) {
    throw new Error('Add targeted people to this cohort before creating campaigns')
  }
  const campaigns = []

  for (const department of DEPARTMENTS) {
    const senioritiesForDept = SENIORITIES.map((seniority) => ({
      seniority,
      recipients: people
        .filter((p) => p.isTarget && p.department === department && p.seniority === seniority)
        .map((p) => ({ name: p.name, designation: p.designation })),
    }))

    const sequencesBySeniority = await ensureInRangeSequencesForDepartment({
      accountName: row.account_name,
      goal: row.goal,
      department,
      messaging: messaging[department],
      recipientsBySeniority: senioritiesForDept,
      sequenceSelection: selection,
    })

    for (const seniority of SENIORITIES) {
      const sequence = sequencesBySeniority[seniority]
      const emailCount = sequence.filter((n) => n.type === 'email').length
      if (emailCount < selection.min || emailCount > selection.max) {
        throw new Error(
          `Sequence for ${department} / ${seniority} has ${emailCount} emails; expected ${selection.min}-${selection.max}`,
        )
      }
      const waitDays = sequence.filter((n) => n.type === 'wait').reduce((sum, n) => sum + (n.days || 0), 0)
      const recipients = senioritiesForDept.find((s) => s.seniority === seniority)?.recipients || []
      campaigns.push({
        key: `${department}::${seniority}`,
        name: `${department} · ${seniority}`,
        department,
        seniority,
        status: 'ready',
        strategy: messaging[department].strategy,
        sequence,
        totalDays: waitDays,
        emailCount,
        recipients,
        recipientCount: recipients.length,
        createdAt: new Date().toISOString(),
      })
    }
  }

  const existing = row.campaign_sequence
  const defaultSequence =
    existing && typeof existing === 'object' && Array.isArray(existing.default)
      ? existing.default
      : campaigns[0]?.sequence || []

  const bundle = {
    default: defaultSequence,
    campaigns,
  }
  await setCampaignSequenceBundle(projectId, bundle)
  return { campaigns, pairs: allDepartmentSeniorityPairs().length }
}

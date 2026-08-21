import {
  createIcpSegment,
  listAccountsForIcpMatching,
  listIcpSegments,
  normalizeFitment,
  VALID_FITMENT,
} from '../api/icp.js'
import {
  asList,
  isIcpEligible,
  listTeamResearchSiteMap,
} from '../api/teamResearch.js'
import { serializeContextTier } from '../utils/contextSerialize.js'
import { createChatCompletion, getAssistantContent } from '../lib/openaiClient.js'
import { DEFAULT_OPENAI_MODEL } from '../lib/openaiModel.js'
import { mapWithConcurrency } from '../lib/mapWithConcurrency.js'
import { logoUrlForDomain } from '../utils/logo.js'
import icpPromptTemplate from '../prompts/icp-segment.md?raw'

const MODEL = DEFAULT_OPENAI_MODEL
/** Cap parallel LLM calls — uncapped Promise.all was overloading the Lambda proxy (503). */
const ICP_SCORE_CONCURRENCY = 4

function unpackContextColumn(raw) {
  const value = raw ?? {}
  return {
    high: value.high ?? value.report_context_high ?? {},
    all: value.all ?? value.report_context_all ?? {},
  }
}

function formatSignalTitles(signals) {
  if (!signals?.length) return '(none)'
  return signals
    .map((s) => String(s.signal || s.field || '').trim())
    .filter(Boolean)
    .join('\n') || '(none)'
}

function facilityLabel(address, siteId) {
  const addr = String(address || '').trim()
  if (addr) return addr
  if (siteId) return `Site ${siteId}`
  return '(unknown facility)'
}

function buildIcpPrompt({
  criteria,
  accountName,
  facilityLabel: label,
  accountSignals,
  facilitySignals,
  accountContext,
  siteContext,
}) {
  const accountHigh = serializeContextTier(accountContext.high)
  const accountAll = serializeContextTier(accountContext.all)
  const siteHigh = serializeContextTier(siteContext.high)
  const siteAll = serializeContextTier(siteContext.all)

  return icpPromptTemplate
    .replaceAll('{{CRITERIA}}', criteria || '(no criteria provided)')
    .replaceAll('{{ACCOUNT_NAME}}', accountName || '(unknown account)')
    .replaceAll('{{ACCOUNT_SIGNALS}}', accountSignals)
    .replaceAll('{{ACCOUNT_CONTEXT_HIGH}}', accountHigh || '(none)')
    .replaceAll('{{ACCOUNT_CONTEXT_ALL}}', accountAll || '(none)')
    .replaceAll('{{FACILITY_LABEL}}', label || '(unknown facility)')
    .replaceAll('{{FACILITY_SIGNALS}}', facilitySignals)
    .replaceAll('{{SITE_CONTEXT_HIGH}}', siteHigh || '(none)')
    .replaceAll('{{SITE_CONTEXT_ALL}}', siteAll || '(none)')
}

async function classifyIcpFitment(input) {
  const prompt = buildIcpPrompt(input)

  const payload = await createChatCompletion({
    model: MODEL,
    response_format: { type: 'json_object' },
    messages: [{ role: 'user', content: prompt }],
  })
  const text = getAssistantContent(payload)
  const parsed = JSON.parse(text)
  const verdict = parsed?.fitment
  if (VALID_FITMENT.has(verdict)) return verdict

  console.warn('[icp] Unexpected model output — defaulting to Low')
  return 'Low'
}

function aggregateFitment(matches) {
  if (matches.some((m) => m.fitment === 'High')) return 'High'
  if (matches.some((m) => m.fitment === 'Medium')) return 'Medium'
  if (matches.length) return 'Low'
  return 'Medium'
}

/**
 * Score facilities with site + account research against ICP criteria.
 * Lookup by site_id; eligibility requires site and account context + signals.
 */
export async function findIcpMatches(criteria, { includeLow = false } = {}) {
  const trimmed = String(criteria || '').trim()
  if (!trimmed) throw new Error('Describe ICP criteria before matching')

  const [accounts, researchBySiteId] = await Promise.all([
    listAccountsForIcpMatching(),
    listTeamResearchSiteMap(),
  ])
  const candidates = []

  for (const account of accounts) {
    if (!account.facilities?.length) continue

    for (const facility of account.facilities) {
      const siteId = String(facility.key || '').trim()
      if (!siteId) continue

      const researchRow = researchBySiteId.get(siteId)
      if (!isIcpEligible(researchRow)) continue

      const address =
        researchRow.site_address ||
        facility.address ||
        ''
      const accountSignals = asList(researchRow.account_level_signals, 'signals')
      const facilitySignals = asList(researchRow.facility_level_signals, 'signals')
      const accountContext = unpackContextColumn(researchRow.account_level_context)
      const siteContext = unpackContextColumn(researchRow.site_level_context)

      candidates.push({
        account,
        siteId,
        address,
        accountSignals,
        facilitySignals,
        accountContext,
        siteContext,
      })
    }
  }

  const scored = await mapWithConcurrency(candidates, ICP_SCORE_CONCURRENCY, async (c) => {
    const label = facilityLabel(c.address, c.siteId)
    try {
      const fitment = await classifyIcpFitment({
        criteria: trimmed,
        accountName: c.account.name,
        facilityLabel: label,
        accountSignals: formatSignalTitles(c.accountSignals),
        facilitySignals: formatSignalTitles(c.facilitySignals),
        accountContext: c.accountContext,
        siteContext: c.siteContext,
      })

      const peopleTotal = c.account.peopleTotal || 0
      const peopleActive = c.account.peopleActive || peopleTotal

      return {
        key: `${c.account.id}:${c.siteId}`,
        abm_account_id: c.account.id,
        account_name: c.account.name,
        account_logo: c.account.logo || logoUrlForDomain(c.account.domain),
        facility_key: c.siteId,
        facility_address: c.address || label,
        fitment: normalizeFitment(fitment),
        people_active: peopleActive,
        people_total: peopleTotal,
        account_facilities_total: c.account.facilities.length,
        facility: c.address || label,
        account: {
          name: c.account.name,
          logo: c.account.logo || logoUrlForDomain(c.account.domain),
        },
        peopleActive,
        peopleTotal,
      }
    } catch (err) {
      console.error(`[icp] Failed to score site ${c.siteId}:`, err)
      return { error: err.message || 'AI scoring failed', candidate: c }
    }
  })

  const failures = scored.filter((row) => row?.error)
  const matches = scored.filter((row) => row && !row.error)

  if (failures.length && !matches.length) {
    throw new Error(
      failures[0]?.error ||
        'AI scoring unavailable. The OpenAI proxy returned errors — wait a moment and try again.',
    )
  }

  if (failures.length) {
    console.warn(`[icp] ${failures.length} of ${scored.length} facilities could not be scored`)
  }

  const ordered = matches.sort((a, b) => {
    const rank = { High: 0, Medium: 1, Low: 2 }
    return (rank[a.fitment] ?? 3) - (rank[b.fitment] ?? 3)
  })

  const filtered = includeLow ? ordered : ordered.filter((m) => m.fitment !== 'Low')
  if (failures.length) {
    filtered.scoringFailures = failures.length
  }
  return filtered
}

/**
 * Persist ICP segment (facility matches keyed by site_id in facility_key).
 */
export async function saveIcpSegment({ segmentName, criteria, matches }) {
  const matchRows = (matches || []).map((m) => ({
    abm_account_id: m.abm_account_id,
    account_name: m.account_name || m.account?.name,
    account_logo: m.account_logo || m.account?.logo || null,
    facility_key: m.facility_key,
    facility_address: m.facility_address || m.facility,
    fitment: normalizeFitment(m.fitment),
    people_active: Number(m.people_active ?? m.peopleActive) || 0,
    people_total: Number(m.people_total ?? m.peopleTotal) || 0,
    account_facilities_total: Number(m.account_facilities_total) || 0,
  }))

  const fitment = aggregateFitment(matchRows)
  const segment = await createIcpSegment({
    segmentName,
    criteria,
    fitment,
    matches: matchRows,
  })

  return segment
}

export { listIcpSegments, aggregateFitment }

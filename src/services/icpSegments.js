import {
  createIcpSegment,
  listAccountsForIcpMatching,
  listIcpSegments,
  normalizeFitment,
  VALID_FITMENT,
} from '../api/icp.js'
import {
  asList,
  findResearchRowByAddress,
  getAccountLevelSignalsFromRows,
  isFacilityResearchReady,
  listTeamResearch,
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

function buildIcpPrompt({ criteria, accountName, facilityAddress, accountSignals, facilitySignals, contextData }) {
  const highStr = serializeContextTier(contextData.high)
  const allStr = serializeContextTier(contextData.all)

  return icpPromptTemplate
    .replaceAll('{{CRITERIA}}', criteria || '(no criteria provided)')
    .replaceAll('{{ACCOUNT_NAME}}', accountName || '(unknown account)')
    .replaceAll('{{FACILITY_ADDRESS}}', facilityAddress || '(unknown facility)')
    .replaceAll('{{ACCOUNT_SIGNALS}}', accountSignals)
    .replaceAll('{{FACILITY_SIGNALS}}', facilitySignals)
    .replaceAll('{{CONTEXT_HIGH}}', highStr || '(none)')
    .replaceAll('{{CONTEXT_ALL}}', allStr || '(none)')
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
 * Score facilities that have research data against ICP criteria.
 * Returns UI rows for AddIcpSegmentPanel (excludes Low by default).
 */
export async function findIcpMatches(criteria, { includeLow = false } = {}) {
  const trimmed = String(criteria || '').trim()
  if (!trimmed) throw new Error('Describe ICP criteria before matching')

  const accounts = await listAccountsForIcpMatching()
  const candidates = []

  for (const account of accounts) {
    if (!account.facilities?.length) continue
    const researchRows = await listTeamResearch(account.id)
    const accountSignals = getAccountLevelSignalsFromRows(researchRows)

    for (const facility of account.facilities) {
      const address = facility.address || ''
      if (!address) continue
      const researchRow = findResearchRowByAddress(researchRows, address)
      if (!isFacilityResearchReady(researchRow)) continue

      const facilitySignals = asList(researchRow.facility_level_signals, 'signals')
      const siteContext = unpackContextColumn(researchRow.site_level_context)

      candidates.push({
        account,
        facility,
        address,
        accountSignals,
        facilitySignals,
        contextData: siteContext,
      })
    }
  }

  const scored = await mapWithConcurrency(candidates, ICP_SCORE_CONCURRENCY, async (c) => {
    let fitment = 'Low'
    try {
      fitment = await classifyIcpFitment({
        criteria: trimmed,
        accountName: c.account.name,
        facilityAddress: c.address,
        accountSignals: formatSignalTitles(c.accountSignals),
        facilitySignals: formatSignalTitles(c.facilitySignals),
        contextData: c.contextData,
      })
    } catch (err) {
      console.error(`[icp] Failed to score "${c.address}":`, err)
      return { error: err.message || 'AI scoring failed', candidate: c }
    }

    const peopleTotal = c.account.peopleTotal || 0
    const peopleActive = c.account.peopleActive || peopleTotal

    return {
      key: `${c.account.id}:${c.facility.key}`,
      abm_account_id: c.account.id,
      account_name: c.account.name,
      account_logo: c.account.logo || logoUrlForDomain(c.account.domain),
      facility_key: c.facility.key,
      facility_address: c.address,
      fitment: normalizeFitment(fitment),
      people_active: peopleActive,
      people_total: peopleTotal,
      account_facilities_total: c.account.facilities.length,
      facility: c.address,
      account: {
        name: c.account.name,
        logo: c.account.logo || logoUrlForDomain(c.account.domain),
      },
      peopleActive,
      peopleTotal,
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
 * Persist ICP segment + stamp icp_id onto matched accounts' icp_ids JSON.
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

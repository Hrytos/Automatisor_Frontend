import { listFacilities, applyFacilityFitments } from '../api/facilities.js'
import { getAskContext } from '../api/askContext.js'
import { getSolution } from '../api/solution.js'
import {
  findResearchRow,
  getAccountLevelSignalsFromRows,
  getFacilityLevelSignalRowsFromResearch,
  isAddressResearchReady,
  isFacilityPipelineComplete,
  listTeamResearch,
} from '../api/teamResearch.js'
import { DEFAULT_SOLUTION_KEY } from '../lib/solutionKeyedData.js'
import { serializeContextTier } from '../utils/contextSerialize.js'
import fitmentPromptTemplate from '../prompts/fitment.md?raw'

const MODEL = 'gpt-4o-mini'
const VALID_VERDICTS = new Set(['Yes', 'No', 'Maybe'])

export function hasFitmentVerdict(fitment) {
  return VALID_VERDICTS.has(fitment)
}

function getApiKey() {
  const key = import.meta.env.VITE_OPENAI_API_KEY
  if (!key) throw new Error('Missing VITE_OPENAI_API_KEY in .env.local')
  return key
}

function textField(value) {
  if (value == null) return ''
  return typeof value === 'string' ? value.trim() : String(value).trim()
}

function formatSignalBlock(signals) {
  if (!signals?.length) return '(none)'
  return signals
    .map((s) => {
      const title = textField(s.signal || s.field)
      const desc = textField(s.description)
      const cost = textField(s.costOfNotAutomating)
      const risk = textField(s.risk)
      const confidence = textField(s.confidence)
      return [
        `- ${title}`,
        desc ? `  Description: ${desc}` : '',
        cost ? `  Cost of not automating: ${cost}` : '',
        risk ? `  Risk: ${risk}` : '',
        confidence ? `  Confidence: ${confidence}` : '',
      ]
        .filter(Boolean)
        .join('\n')
    })
    .join('\n\n')
}

function buildFitmentPrompt({ solution, siteLabel, contextData, accountSignals, facilitySignals }) {
  const highStr = serializeContextTier(contextData.high)
  const allStr = serializeContextTier(contextData.all)
  const solutionStr = textField(solution) || '(no solution description provided — default to Maybe)'

  return fitmentPromptTemplate
    .replaceAll('{{SOLUTION}}', solutionStr)
    .replaceAll('{{SITE_LABEL}}', siteLabel)
    .replaceAll('{{ACCOUNT_SIGNALS}}', formatSignalBlock(accountSignals))
    .replaceAll('{{FACILITY_SIGNALS}}', formatSignalBlock(facilitySignals))
    .replaceAll('{{CONTEXT_HIGH}}', highStr)
    .replaceAll('{{CONTEXT_ALL}}', allStr)
}

async function classifyFacilityFit(input) {
  const prompt = buildFitmentPrompt(input)

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${getApiKey()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: MODEL,
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content: prompt }],
    }),
  })

  const payload = await res.json().catch(() => ({}))
  if (!res.ok) {
    console.error('[fitment] OpenAI error:', payload?.error?.message)
    return 'Maybe'
  }

  try {
    const text = payload?.choices?.[0]?.message?.content ?? ''
    const parsed = JSON.parse(text)
    const verdict = parsed?.fitment
    if (VALID_VERDICTS.has(verdict)) return verdict
  } catch {
    // fall through
  }

  console.warn('[fitment] Unexpected model output — defaulting to Maybe')
  return 'Maybe'
}

/** Classify one facility using extracted signals + merged context. */
export async function classifySiteFitment(accountId, researchRow, { overwrite = false } = {}) {
  if (!researchRow?.site_id || !isFacilityPipelineComplete(researchRow)) {
    return 'Maybe'
  }

  const address = researchRow.site_address || ''
  const siteLabel = address ? `Site: ${address}` : `Site ${researchRow.site_id}`
  const solution = await getSolution(accountId)
  const contextData = await getAskContext(accountId, address || researchRow.site_id)

  const signalOpts = { solutionKey: DEFAULT_SOLUTION_KEY, nestedKey: 'signals' }
  const accountSignals = getAccountLevelSignalsFromRows([researchRow], signalOpts)
  const facilitySignals = getFacilityLevelSignalRowsFromResearch([researchRow], signalOpts).filter(
    (s) => String(s.siteId) === String(researchRow.site_id),
  )

  return classifyFacilityFit({
    solution,
    siteLabel,
    contextData,
    accountSignals,
    facilitySignals,
  })
}

/**
 * Classify fitment for facilities with completed pipeline.
 * Fitment is stored in account_sites.metadata.fitment (Yes/No/Maybe).
 */
export async function runFitmentForAccount(accountId) {
  const [facilities, researchRows] = await Promise.all([
    listFacilities(accountId),
    listTeamResearch(accountId),
  ])

  if (!facilities.length) return

  const fitmentsByKey = {}

  const classifications = await Promise.all(
    facilities.map(async (facility) => {
      const address = facility.address ?? ''
      const siteId = facility.siteId ?? facility.key
      const row = findResearchRow(researchRows, { siteId, address })

      if (!isAddressResearchReady(researchRows, address, siteId)) return null
      if (hasFitmentVerdict(facility.fitment)) return null

      let verdict = 'Maybe'
      try {
        verdict = await classifySiteFitment(accountId, row)
      } catch (err) {
        console.error(`[fitment] Failed to classify facility "${address || siteId}":`, err)
      }
      return { key: facility.key, verdict }
    }),
  )

  for (const result of classifications) {
    if (!result) continue
    fitmentsByKey[result.key] = { fitment: result.verdict }
  }

  if (!Object.keys(fitmentsByKey).length) return

  await applyFacilityFitments(accountId, fitmentsByKey)
}

/** Classify research-ready directory rows that still lack a verdict. */
export async function runFitmentForDirectoryRows(rows) {
  const accountIds = [
    ...new Set(
      (rows || [])
        .filter((r) => r.researchReady && !hasFitmentVerdict(r.fitment))
        .map((r) => r.accountId)
        .filter(Boolean),
    ),
  ]
  for (const accountId of accountIds) {
    await runFitmentForAccount(accountId)
  }
}

import { listFacilities, applyFacilityFitments } from '../api/facilities.js'
import { getAskContext } from '../api/askContext.js'
import { getSolution, isSolutionReady } from '../api/solution.js'
import {
  findResearchRow,
  getAccountLevelSignalsFromRows,
  getFacilityLevelSignalRowsFromResearch,
  hasFacilitySignalCoverage,
  isAddressResearchReady,
  listTeamResearch,
} from '../api/teamResearch.js'
import { DEFAULT_SOLUTION_KEY } from '../lib/solutionKeyedData.js'
import { createChatCompletion, getAssistantContent } from '../lib/openaiClient.js'
import { DEFAULT_OPENAI_MODEL } from '../lib/openaiModel.js'
import { mapWithConcurrency } from '../lib/mapWithConcurrency.js'
import { serializeContextTier } from '../utils/contextSerialize.js'
import fitmentPromptTemplate from '../prompts/fitment.md?raw'

const MODEL = DEFAULT_OPENAI_MODEL
const FITMENT_SCORE_CONCURRENCY = 2
const VALID_VERDICTS = new Set(['Yes', 'No', 'Maybe'])

export function hasFitmentVerdict(fitment) {
  return VALID_VERDICTS.has(fitment)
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

  try {
    const payload = await createChatCompletion({
      model: MODEL,
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content: prompt }],
    })
    const text = getAssistantContent(payload)
    const parsed = JSON.parse(text)
    const verdict = parsed?.fitment
    const rawScore = typeof parsed?.score === 'string' ? Number(parsed.score) : parsed?.score
    if (
      !VALID_VERDICTS.has(verdict) ||
      typeof rawScore !== 'number' ||
      !Number.isFinite(rawScore) ||
      rawScore < 0 ||
      rawScore > 1
    ) {
      throw new Error('Invalid Solution Fit response')
    }

    const score = Math.round(rawScore * 20) / 20
    const fitment = score >= 0.8 ? 'Yes' : score >= 0.4 ? 'Maybe' : 'No'
    return { fitment, score }
  } catch (err) {
    console.error('[fitment] OpenAI error:', err.message)
    throw err
  }
}

/** Classify one facility using extracted signals + merged context. */
export async function classifySiteFitment(accountId, researchRow, { overwrite = false } = {}) {
  if (!(await isSolutionReady())) return null
  if (!researchRow?.site_id || !hasFacilitySignalCoverage(researchRow)) {
    return null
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
 * Fitment is stored in automatisor_team_site_data.solution_fit as { fitment, score }.
 */
export async function runFitmentForAccount(accountId) {
  // Solution Fit is meaningless without a complete My Solution.
  if (!(await isSolutionReady())) return

  const [facilities, researchRows] = await Promise.all([
    listFacilities(accountId),
    listTeamResearch(accountId),
  ])

  if (!facilities.length) return

  const fitmentsByKey = {}

  const classifications = await mapWithConcurrency(facilities, FITMENT_SCORE_CONCURRENCY, async (facility) => {
    const address = facility.address ?? ''
    const siteId = facility.siteId ?? facility.key
    const row = findResearchRow(researchRows, { siteId, address })

    if (!isAddressResearchReady(researchRows, address, siteId)) return null
    if (!hasFacilitySignalCoverage(row)) return null
    if (hasFitmentVerdict(facility.fitment) && facility.solutionFitScore != null) return null

    let classification = null
    try {
      classification = await classifySiteFitment(accountId, row)
    } catch (err) {
      console.error(`[fitment] Failed to classify facility "${address || siteId}":`, err)
    }
    return classification ? { key: facility.key, ...classification } : null
  })

  for (const result of classifications) {
    if (!result) continue
    fitmentsByKey[result.key] = { fitment: result.fitment, score: result.score }
  }

  if (!Object.keys(fitmentsByKey).length) return

  await applyFacilityFitments(accountId, fitmentsByKey)
}

/** Classify research-ready directory rows that still lack a verdict. */
export async function runFitmentForDirectoryRows(rows) {
  if (!(await isSolutionReady())) return

  const accountIds = [
    ...new Set(
      (rows || [])
        .filter((r) => r.researchReady && (!hasFitmentVerdict(r.fitment) || r.solutionFitScore == null))
        .map((r) => r.accountId)
        .filter(Boolean),
    ),
  ]
  for (const accountId of accountIds) {
    await runFitmentForAccount(accountId)
  }
}

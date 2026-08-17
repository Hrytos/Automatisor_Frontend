import { listFacilities, applyFacilityFitments } from '../api/facilities.js'
import { getAskContext } from '../api/askContext.js'
import { getSolution } from '../api/solution.js'
import {
  isAddressResearchReady,
  listCustomerSiteResearch,
} from '../api/customerSitesResearch.js'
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

function buildFitmentPrompt(solution, siteLabel, contextData) {
  const highStr = serializeContextTier(contextData.high)
  const allStr = serializeContextTier(contextData.all)
  const solutionStr = solution || '(no solution description provided — default to Maybe)'

  return fitmentPromptTemplate
    .replaceAll('{{SOLUTION}}', solutionStr)
    .replaceAll('{{SITE_LABEL}}', siteLabel)
    .replaceAll('{{CONTEXT_HIGH}}', highStr)
    .replaceAll('{{CONTEXT_ALL}}', allStr)
}

async function classifyFacilityFit({ solution, siteLabel, contextScope, contextData }) {
  const prompt = buildFitmentPrompt(solution, siteLabel, contextData)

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

/**
 * Classify fitment for facilities that have research data (signals + site context).
 * Does not change preAssessmentStatus. Existing verdicts are never overwritten.
 */
export async function runFitmentForAccount(accountId) {
  const [facilities, solution, researchRows] = await Promise.all([
    listFacilities(accountId),
    getSolution(accountId),
    listCustomerSiteResearch(accountId),
  ])

  if (!facilities.length) return

  const fitmentsByKey = {}

  const classifications = await Promise.all(
    facilities.map(async (facility) => {
      const address = facility.address ?? ''
      const siteId = facility.siteId ?? facility.key

      if (!isAddressResearchReady(researchRows, address, siteId)) return null
      if (hasFitmentVerdict(facility.fitment)) return null

      let verdict = 'Maybe'
      try {
        const contextScope = address || siteId
        const contextData = await getAskContext(accountId, contextScope)
        const siteLabel = address ? `Site: ${address}` : `Site ${siteId}`
        verdict = await classifyFacilityFit({
          solution,
          siteLabel,
          contextData,
        })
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

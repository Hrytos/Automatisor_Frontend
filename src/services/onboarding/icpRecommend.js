/**
 * Onboarding step 3 — ICP segment recommendations in the browser.
 * One chat/completions call via the existing OpenAI Lambda proxy (same as Step 4).
 */

import icpPromptTemplate from '../../prompts/onboarding/icp-recommendations.md?raw'
import { createChatCompletion, getAssistantContent } from '../../lib/openaiClient.js'
import { DEFAULT_OPENAI_MODEL } from '../../lib/openaiModel.js'

const AXES = new Set(['operation', 'scale', 'trigger', 'vertical', 'workflow'])
const MAX_ICP_SEGMENTS = 3

function fill(template, values) {
  let out = template
  for (const [key, value] of Object.entries(values)) {
    out = out.replaceAll(`{{${key}}}`, value)
  }
  return out
}

function cleanText(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
}

function asBlock(text, fallback = '(none)') {
  const value = String(text || '').trim()
  return value || fallback
}

function proofBlock(fitProfile) {
  const points = fitProfile.proof_points || fitProfile.proofPoints || []
  if (!Array.isArray(points) || !points.length) return '(none)'
  return points
    .map((point) => {
      const customer = String(point.customer || '').trim() || 'Unknown customer'
      const result = String(point.result || '').trim() || 'no result recorded'
      return `- ${customer}: ${result}`
    })
    .join('\n')
}

function normalizeSegments(rows) {
  const normalized = (rows || [])
    .map((row, index) => ({
      rank: Number.isInteger(row.rank) && row.rank > 0 ? row.rank : index + 1,
      name: cleanText(row.name),
      axis: AXES.has(row.axis) ? row.axis : 'operation',
      criteria: cleanText(row.criteria),
      why: cleanText(row.why),
    }))
    .filter((row) => row.name && row.criteria)
    .sort((a, b) => a.rank - b.rank)

  return normalized.slice(0, MAX_ICP_SEGMENTS).map((row, index) => ({ ...row, rank: index + 1 }))
}

/**
 * Recommend ICP segments from a wizard fit profile.
 * Intentionally a single LLM request — shares the global OpenAI slot cap with Step 4.
 */
export async function recommendIcpFromProfile(fitProfile, { onProgress } = {}) {
  const name = String(fitProfile.name || 'offering').trim()
  onProgress?.({ phase: 'researching', detail: `Ideal facility profiles for ${name}` })

  const prompt = fill(icpPromptTemplate, {
    VENDOR_NAME: fitProfile.vendor || fitProfile.domain || '',
    VENDOR_DOMAIN: fitProfile.domain || '',
    OFFERING_NAME: fitProfile.name || '',
    OFFERING_DESCRIPTION: asBlock(fitProfile.description),
    GOOD_FIT: asBlock(fitProfile.goodFitText),
    BAD_FIT: asBlock(fitProfile.badFitText),
    PROOF_POINTS: proofBlock(fitProfile),
  })

  const payload = await createChatCompletion({
    model: DEFAULT_OPENAI_MODEL,
    response_format: { type: 'json_object' },
    messages: [{ role: 'user', content: prompt }],
  })

  let data
  try {
    data = JSON.parse(getAssistantContent(payload))
  } catch {
    const text = getAssistantContent(payload)
    throw new Error(`Model returned non-JSON: ${String(text).slice(0, 200)}`)
  }

  const segments = normalizeSegments(data?.segments)
  if (!segments.length) {
    return {
      error: cleanText(data?.note) || 'No ideal facility profiles returned',
      segments: [],
      note: cleanText(data?.note),
    }
  }

  return {
    segments,
    note: cleanText(data?.note),
    name: cleanText(data?.name) || fitProfile.name || '',
  }
}

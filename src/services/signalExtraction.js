import { serializeContextTier } from '../utils/contextSerialize.js'
import { createChatCompletion, getAssistantContent } from '../lib/openaiClient.js'
import { DEFAULT_OPENAI_MODEL } from '../lib/openaiModel.js'
import { normalizeExtractedSignals } from '../lib/signalNormalize.js'
import { buildResearchFieldPool, getResearchField } from '../lib/researchFieldPool.js'
import accountSignalsPrompt from '../prompts/extract-account-signals.md?raw'
import siteSignalsPrompt from '../prompts/extract-site-signals.md?raw'

const MODEL = DEFAULT_OPENAI_MODEL

function unpackContextColumn(raw) {
  const value = raw ?? {}
  return {
    high: value.high ?? value.report_context_high ?? {},
    all: value.all ?? value.report_context_all ?? {},
  }
}

function textField(value) {
  if (value == null) return ''
  return typeof value === 'string' ? value.trim() : String(value).trim()
}

async function callExtractionPrompt(prompt) {
  const payload = await createChatCompletion({
    model: MODEL,
    response_format: { type: 'json_object' },
    messages: [{ role: 'user', content: prompt }],
  })

  const text = getAssistantContent(payload)
  return normalizeExtractedSignals(JSON.parse(text))
}

function resolveEvidenceField(pool, requestedLabel, tier) {
  const exact = getResearchField(pool, requestedLabel, tier)
  if (exact) return exact

  const prefix = requestedLabel.split(':', 1)[0].trim()
  const prefixed = getResearchField(pool, prefix, tier)
  if (prefixed) return prefixed

  const requested = requestedLabel.toLowerCase()
  for (const field of pool.values()) {
    if (field.tier !== tier) continue
    const sourceText = `${field.value} ${field.description}`.toLowerCase()
    if (
      field.label.toLowerCase() === requested ||
      requested.includes(field.value.toLowerCase()) ||
      requested.includes(field.description.toLowerCase())
    ) {
      return field
    }
  }

  return null
}

export function validateEvidenceFields(signals, { report, context, scope } = {}) {
  const pool = buildResearchFieldPool({ report, context, scope })

  return signals.flatMap((signal) => {
    const labels = signal.evidenceFields || []
    if (!labels.length) return []

    const preferredTier = signal.confidence === 'High' ? 'high' : 'all'
    const fields = labels.map((label) => resolveEvidenceField(pool, label, preferredTier))
    if (fields.some((field) => !field)) return []

    return [{
      ...signal,
      confidence: preferredTier === 'high' ? 'High' : 'Medium',
      evidenceFields: fields.map((field) => field.label),
    }]
  })
}

export async function extractAccountSignals({ solution, accountContext, accountReport }) {
  const pack = unpackContextColumn(accountContext)
  const prompt = accountSignalsPrompt
    .replaceAll('{{SOLUTION}}', textField(solution) || '(no solution provided)')
    .replaceAll('{{CONTEXT_HIGH}}', serializeContextTier(pack.high))
    .replaceAll('{{CONTEXT_ALL}}', serializeContextTier(pack.all))

  const signals = await callExtractionPrompt(prompt)
  return validateEvidenceFields(signals, {
    report: accountReport,
    context: accountContext,
    scope: 'account',
  })
}

export async function extractSiteSignals({ solution, siteContext, siteReport, siteLabel }) {
  const pack = unpackContextColumn(siteContext)
  const prompt = siteSignalsPrompt
    .replaceAll('{{SOLUTION}}', textField(solution) || '(no solution provided)')
    .replaceAll('{{SITE_LABEL}}', textField(siteLabel) || 'Site')
    .replaceAll('{{CONTEXT_HIGH}}', serializeContextTier(pack.high))
    .replaceAll('{{CONTEXT_ALL}}', serializeContextTier(pack.all))

  const signals = await callExtractionPrompt(prompt)
  const validated = validateEvidenceFields(signals, {
    report: siteReport,
    context: siteContext,
    scope: 'site',
  })
  return validated.map((row) => ({
    ...row,
    facility: textField(siteLabel) || undefined,
  }))
}

export { MAX_SIGNAL_COUNT, TARGET_SIGNAL_COUNT } from '../lib/signalNormalize.js'

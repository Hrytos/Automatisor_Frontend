import { serializeContextTier } from '../utils/contextSerialize.js'
import { createChatCompletion, getAssistantContent } from '../lib/openaiClient.js'
import { DEFAULT_OPENAI_MODEL } from '../lib/openaiModel.js'
import { normalizeExtractedSignals } from '../lib/signalNormalize.js'
import { validateEvidenceFields } from '../lib/signalEvidenceValidate.js'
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

export { validateEvidenceFields } from '../lib/signalEvidenceValidate.js'

export async function extractAccountSignals({ solution, accountContext, accountReport, fieldCatalog = '' }) {
  const pack = unpackContextColumn(accountContext)
  const prompt = accountSignalsPrompt
    .replaceAll('{{SOLUTION}}', textField(solution) || '(no solution provided)')
    .replaceAll('{{CONTEXT_HIGH}}', serializeContextTier(pack.high))
    .replaceAll('{{CONTEXT_ALL}}', serializeContextTier(pack.all))
    .replaceAll('{{FIELD_CATALOG}}', textField(fieldCatalog) || '(use exact Label strings from context lines above)')

  const signals = await callExtractionPrompt(prompt)
  return validateEvidenceFields(signals, {
    report: accountReport,
    context: accountContext,
    scope: 'account',
  })
}

export async function extractSiteSignals({ solution, siteContext, siteReport, siteLabel, fieldCatalog = '' }) {
  const pack = unpackContextColumn(siteContext)
  const prompt = siteSignalsPrompt
    .replaceAll('{{SOLUTION}}', textField(solution) || '(no solution provided)')
    .replaceAll('{{SITE_LABEL}}', textField(siteLabel) || 'Site')
    .replaceAll('{{CONTEXT_HIGH}}', serializeContextTier(pack.high))
    .replaceAll('{{CONTEXT_ALL}}', serializeContextTier(pack.all))
    .replaceAll('{{FIELD_CATALOG}}', textField(fieldCatalog) || '(use exact Label strings from context lines above)')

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

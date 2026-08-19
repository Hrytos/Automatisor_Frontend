import { serializeContextTier } from '../utils/contextSerialize.js'
import { createChatCompletion, getAssistantContent } from '../lib/openaiClient.js'
import { DEFAULT_OPENAI_MODEL } from '../lib/openaiModel.js'
import { normalizeExtractedSignals } from '../lib/signalNormalize.js'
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

export async function extractAccountSignals({ solution, accountContext }) {
  const pack = unpackContextColumn(accountContext)
  const prompt = accountSignalsPrompt
    .replaceAll('{{SOLUTION}}', textField(solution) || '(no solution provided)')
    .replaceAll('{{CONTEXT_HIGH}}', serializeContextTier(pack.high))
    .replaceAll('{{CONTEXT_ALL}}', serializeContextTier(pack.all))

  return callExtractionPrompt(prompt)
}

export async function extractSiteSignals({ solution, siteContext, siteLabel }) {
  const pack = unpackContextColumn(siteContext)
  const prompt = siteSignalsPrompt
    .replaceAll('{{SOLUTION}}', textField(solution) || '(no solution provided)')
    .replaceAll('{{SITE_LABEL}}', textField(siteLabel) || 'Site')
    .replaceAll('{{CONTEXT_HIGH}}', serializeContextTier(pack.high))
    .replaceAll('{{CONTEXT_ALL}}', serializeContextTier(pack.all))

  const signals = await callExtractionPrompt(prompt)
  return signals.map((row) => ({
    ...row,
    facility: textField(siteLabel) || undefined,
  }))
}

export { MAX_SIGNAL_COUNT, TARGET_SIGNAL_COUNT } from '../lib/signalNormalize.js'

import { serializeContextTier } from '../utils/contextSerialize.js'
import accountSignalsPrompt from '../prompts/extract-account-signals.md?raw'
import siteSignalsPrompt from '../prompts/extract-site-signals.md?raw'

const MODEL = 'gpt-4o-mini'
const VALID_RISKS = new Set(['High', 'Medium', 'Low'])
const VALID_CONFIDENCE = new Set(['High', 'Medium', 'Low'])
const TARGET_SIGNAL_COUNT = 6

function getApiKey() {
  const key = import.meta.env.VITE_OPENAI_API_KEY
  if (!key) throw new Error('Missing VITE_OPENAI_API_KEY in .env.local')
  return key
}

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

function normalizeSignalRow(raw, index) {
  const signal = textField(raw?.signal || raw?.field || `Signal ${index + 1}`)
  const description = textField(raw?.description)
  const costOfNotAutomating = textField(raw?.costOfNotAutomating || raw?.cost_of_not_automating)
  const risk = VALID_RISKS.has(raw?.risk) ? raw.risk : 'Medium'
  const confidence = VALID_CONFIDENCE.has(raw?.confidence) ? raw.confidence : 'Medium'
  return { signal, description, costOfNotAutomating, risk, confidence }
}

function normalizeSignals(parsed) {
  const list = Array.isArray(parsed?.signals) ? parsed.signals : []
  return list.slice(0, TARGET_SIGNAL_COUNT).map(normalizeSignalRow)
}

async function callExtractionPrompt(prompt) {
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
    throw new Error(payload?.error?.message || 'Signal extraction failed')
  }

  const text = payload?.choices?.[0]?.message?.content ?? ''
  return normalizeSignals(JSON.parse(text))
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

export { TARGET_SIGNAL_COUNT }

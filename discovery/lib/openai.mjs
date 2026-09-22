/**
 * OpenAI helpers.
 *
 * `completeJson` — Chat Completions JSON mode, used for the intent check.
 * `researchJson` — Responses API with the built-in web_search tool, used for
 *   the per-candidate relevance check. Mirrors the Python
 *   `MapsRelevanceClient`, which also grounds its answer in web search.
 */

import { openAiKey } from './env.mjs'

const CHAT_URL = 'https://api.openai.com/v1/chat/completions'
const RESPONSES_URL = 'https://api.openai.com/v1/responses'
const RETRYABLE = new Set([429, 500, 502, 503, 504])

/**
 * Discovery runs on Luna only — both the intent check and the relevance check.
 * Pinned deliberately, so a stray OPENAI_MODEL in the environment cannot
 * silently move this feature onto a different model.
 */
export const DEFAULT_MODEL = 'gpt-5.6-luna'

function requireKey() {
  const key = openAiKey()
  if (!key) throw new Error('Missing OPENAI_API_KEY (or VITE_OPENAI_API_KEY in repo .env.local)')
  return key
}

/** Concatenate the assistant text out of a Responses API payload. */
function collectText(payload) {
  const parts = []
  for (const item of payload?.output || []) {
    if (item.type !== 'message') continue
    for (const part of item.content || []) {
      if (typeof part.text === 'string') parts.push(part.text)
    }
  }
  return parts.join('').trim()
}

/** Every URL the model cited, de-duplicated, so a verdict stays traceable. */
function collectCitations(payload) {
  const urls = []
  for (const item of payload?.output || []) {
    if (item.type !== 'message') continue
    for (const part of item.content || []) {
      for (const note of part.annotations || []) {
        if (note?.url && !urls.includes(note.url)) urls.push(note.url)
      }
    }
  }
  return urls
}

export async function completeJson(prompt, { model = DEFAULT_MODEL, retries = 1 } = {}) {
  const key = requireKey()

  let lastError = null
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const res = await fetch(CHAT_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          response_format: { type: 'json_object' },
          messages: [{ role: 'user', content: prompt }],
        }),
      })
      const payload = await res.json().catch(() => ({}))
      if (!res.ok) {
        const error = new Error(payload?.error?.message || `OpenAI failed (${res.status})`)
        error.status = res.status
        throw error
      }
      const text = payload?.choices?.[0]?.message?.content ?? ''
      try {
        return JSON.parse(text)
      } catch {
        const err = new Error(`Model returned non-JSON: ${String(text).slice(0, 200)}`)
        err.retryable = true
        throw err
      }
    } catch (err) {
      lastError = err
      const retryable = err.retryable || RETRYABLE.has(err?.status)
      if (!retryable || attempt >= retries) throw err
      await new Promise((done) => setTimeout(done, 1000 * 2 ** attempt))
    }
  }
  throw lastError
}

/** One web-search-grounded prompt with a strict JSON schema. */
export async function researchJson(
  prompt,
  { model = DEFAULT_MODEL, schema, retries = 1, maxSearches = 4 } = {},
) {
  const key = requireKey()

  const body = {
    model,
    input: prompt,
    tools: [{ type: 'web_search' }],
    max_tool_calls: maxSearches,
  }
  if (schema) {
    body.text = { format: { type: 'json_schema', name: 'relevance', strict: true, schema } }
  }

  let lastError = null
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const res = await fetch(RESPONSES_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const payload = await res.json().catch(() => ({}))
      if (!res.ok) {
        const error = new Error(payload?.error?.message || `OpenAI failed (${res.status})`)
        error.status = res.status
        throw error
      }

      const raw = collectText(payload)
      if (!raw) throw new Error('Model returned an empty response')

      let data = raw
      if (schema) {
        try {
          data = JSON.parse(raw)
        } catch {
          const err = new Error(`Model returned non-JSON: ${raw.slice(0, 200)}`)
          err.retryable = true
          throw err
        }
      }
      return { data, citations: collectCitations(payload) }
    } catch (err) {
      lastError = err
      const retryable = err.retryable || RETRYABLE.has(err?.status)
      if (!retryable || attempt >= retries) throw err
      await new Promise((done) => setTimeout(done, 1500 * 2 ** attempt))
    }
  }
  throw lastError
}

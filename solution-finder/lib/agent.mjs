/**
 * Research agent — OpenAI Responses API with the built-in web_search tool.
 *
 * Replaces the hand-built crawler in ../code-files: no sitemaps, no robots.txt,
 * no junk-path heuristics. The model finds and reads the pages itself, and the
 * API hands back citations so every answer stays traceable.
 *
 * When this ports into the app it has to run server-side (the Lambda), both to
 * keep the key off the browser and because this endpoint is not CORS-friendly.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_OPENAI_MODEL } from './model.mjs'

const PROMPT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'prompts')
const RESPONSES_URL = 'https://api.openai.com/v1/responses'
const RETRYABLE = new Set([429, 500, 502, 503, 504])

export const MODEL = DEFAULT_OPENAI_MODEL

export function readPrompt(name) {
  return readFileSync(resolve(PROMPT_DIR, name), 'utf8')
}

export function fillPrompt(template, values) {
  let out = template
  for (const [key, value] of Object.entries(values)) out = out.replaceAll(`{{${key}}}`, value)
  return out
}

/** Every URL the model actually cited, in order, de-duplicated. */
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

function collectText(payload) {
  if (typeof payload?.output_text === 'string' && payload.output_text) return payload.output_text
  return (payload?.output || [])
    .filter((item) => item.type === 'message')
    .flatMap((item) => item.content || [])
    .map((part) => part.text || '')
    .join('')
}

function countSearches(payload) {
  return (payload?.output || []).filter((item) => item.type === 'web_search_call').length
}

/**
 * What the agent actually did, in order: the queries it ran and the pages it opened.
 *
 * The Responses API reports each tool call's `action`, which is the only real window
 * into the run — reasoning summaries come back empty for this model, so we can see
 * behaviour but not deliberation. Worth keeping: a bad result is usually a bad search.
 */
export function collectActions(payload) {
  const actions = []
  for (const item of payload?.output || []) {
    if (item.type !== 'web_search_call') continue
    const action = item.action || {}
    if (action.type === 'search') {
      const queries = action.queries?.length ? action.queries : [action.query].filter(Boolean)
      for (const query of queries) actions.push({ kind: 'search', value: query, status: item.status })
    } else if (action.type === 'open_page' && action.url) {
      actions.push({ kind: 'open', value: action.url, status: item.status })
    } else if (action.type) {
      actions.push({ kind: action.type, value: action.url || action.query || '', status: item.status })
    }
  }
  return actions
}

export function collectUsage(payload) {
  const usage = payload?.usage || {}
  return {
    inputTokens: usage.input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
    reasoningTokens: usage.output_tokens_details?.reasoning_tokens ?? 0,
    cachedTokens: usage.input_tokens_details?.cached_tokens ?? 0,
    totalTokens: usage.total_tokens ?? 0,
  }
}

/**
 * Strip the inline `([label](url))` citation markers the model appends to prose.
 * They belong in `citations`, not in text a person is meant to read.
 */
function stripInlineCitations(text) {
  return String(text || '')
    .replace(/\s*\(\[[^\]]*\]\([^)]*\)(?:,\s*\[[^\]]*\]\([^)]*\))*\)/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

export function cleanOfferingText(value) {
  return stripInlineCitations(value)
}

/**
 * Run one research prompt with web search enabled.
 * @returns {Promise<{ data, citations, searches, actions, usage, raw }>}
 */
export async function researchJson(prompt, { model = MODEL, schema, retries = 2, maxSearches = 12 } = {}) {
  const key = process.env.OPENAI_API_KEY
  if (!key) throw new Error('Missing OPENAI_API_KEY in .env')

  const body = {
    model,
    input: prompt,
    tools: [{ type: 'web_search' }],
    max_tool_calls: maxSearches,
  }
  if (schema) {
    body.text = { format: { type: 'json_schema', name: 'research', strict: true, schema } }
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
          throw new Error(`Model returned non-JSON: ${raw.slice(0, 200)}`)
        }
      }
      return {
        data,
        citations: collectCitations(payload),
        searches: countSearches(payload),
        actions: collectActions(payload),
        usage: collectUsage(payload),
        raw,
      }
    } catch (err) {
      lastError = err
      if (!RETRYABLE.has(err?.status) || attempt >= retries) throw err
      await new Promise((done) => setTimeout(done, 1500 * 2 ** attempt))
    }
  }
  throw lastError
}

/**
 * Structured JSON completion without web search — for steps that derive from
 * prior pipeline output (ICP recommendations, assemble).
 */
export async function completeJson(prompt, { model = MODEL, schema, retries = 2 } = {}) {
  const key = process.env.OPENAI_API_KEY
  if (!key) throw new Error('Missing OPENAI_API_KEY in .env')

  const body = { model, input: prompt }
  if (schema) {
    body.text = { format: { type: 'json_schema', name: 'completion', strict: true, schema } }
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
          throw new Error(`Model returned non-JSON: ${raw.slice(0, 200)}`)
        }
      }
      return { data, usage: collectUsage(payload), raw }
    } catch (err) {
      lastError = err
      if (!RETRYABLE.has(err?.status) || attempt >= retries) throw err
      await new Promise((done) => setTimeout(done, 1500 * 2 ** attempt))
    }
  }
  throw lastError
}

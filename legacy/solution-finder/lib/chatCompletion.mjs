/**
 * Chat Completions client for the Discover ICP pipeline.
 *
 * Matches src/lib/openaiClient.js + icpPipeline.js — not the Responses API
 * used for vendor research in agent.mjs.
 */

import { DEFAULT_OPENAI_MODEL } from './model.mjs'

const CHAT_URL = 'https://api.openai.com/v1/chat/completions'
const RETRYABLE = new Set([429, 500, 502, 503, 504])

export function openAiKey() {
  return process.env.OPENAI_API_KEY || process.env.VITE_OPENAI_API_KEY || ''
}

export function getAssistantContent(payload) {
  return payload?.choices?.[0]?.message?.content ?? ''
}

export async function createChatCompletion(body, { retries = 2 } = {}) {
  const key = openAiKey()
  if (!key) {
    throw new Error('Missing OPENAI_API_KEY (or VITE_OPENAI_API_KEY in repo .env.local)')
  }

  let lastError = null
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const res = await fetch(CHAT_URL, {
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
      return payload
    } catch (err) {
      lastError = err
      if (!RETRYABLE.has(err?.status) || attempt >= retries) throw err
      await new Promise((done) => setTimeout(done, 1200 * 2 ** attempt))
    }
  }
  throw lastError
}

export async function completeJson(prompt, { model = process.env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL, retries = 2 } = {}) {
  let lastError = null
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const payload = await createChatCompletion({
        model,
        response_format: { type: 'json_object' },
        messages: [{ role: 'user', content: prompt }],
      })
      const text = getAssistantContent(payload)
      try {
        return { data: JSON.parse(text), usage: payload?.usage || null }
      } catch {
        const err = new Error(`Model returned non-JSON: ${String(text).slice(0, 200)}`)
        err.retryable = true
        throw err
      }
    } catch (err) {
      lastError = err
      const retryable = err.retryable || RETRYABLE.has(err?.status)
      if (!retryable || attempt >= retries) throw err
      await new Promise((done) => setTimeout(done, 1200 * 2 ** attempt))
    }
  }
  throw lastError
}

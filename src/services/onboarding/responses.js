/**
 * OpenAI Responses API with web_search — prompts live in src/prompts/onboarding/.
 * API calls go through openaiClient (direct dev key or Lambda proxy).
 */

import { createResponse } from '../../lib/openaiClient.js'
import { DEFAULT_OPENAI_MODEL } from '../../lib/openaiModel.js'

const RETRYABLE = new Set([429, 500, 502, 503, 504])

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

export async function researchJson(prompt, { schema, maxSearches = 8, retries = 1 } = {}) {
  const body = {
    model: DEFAULT_OPENAI_MODEL,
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
      const payload = await createResponse(body)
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

      return { data, searches: countSearches(payload), model: DEFAULT_OPENAI_MODEL }
    } catch (err) {
      lastError = err
      if (!RETRYABLE.has(err?.status) || attempt >= retries) throw err
      await new Promise((done) => setTimeout(done, 1500 * 2 ** attempt))
    }
  }
  throw lastError
}

/**
 * OpenAI Responses API with web_search for geo discovery (relevance + area propose).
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

export async function researchJson(
  prompt,
  { schema, schemaName = 'discovery_research', maxSearches = 8, retries = 1 } = {},
) {
  const body = {
    model: DEFAULT_OPENAI_MODEL,
    input: prompt,
    tools: [{ type: 'web_search' }],
    max_tool_calls: maxSearches,
  }
  if (schema) {
    body.text = { format: { type: 'json_schema', name: schemaName, strict: true, schema } }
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
          const err = new Error(`Model returned non-JSON: ${raw.slice(0, 200)}`)
          err.retryable = true
          throw err
        }
      }
      return { data, citations: collectCitations(payload), model: DEFAULT_OPENAI_MODEL }
    } catch (err) {
      lastError = err
      const retryable = err.retryable || RETRYABLE.has(err?.status)
      if (!retryable || attempt >= retries) throw err
      await new Promise((done) => setTimeout(done, 1500 * 2 ** attempt))
    }
  }
  throw lastError
}

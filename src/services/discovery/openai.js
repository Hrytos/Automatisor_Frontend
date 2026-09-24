import { createChatCompletion, getAssistantContent } from '../../lib/openaiClient.js'
import { DEFAULT_OPENAI_MODEL } from '../../lib/openaiModel.js'

const RETRYABLE = new Set([429, 500, 502, 503, 504])

export async function completeJson(prompt, { retries = 1 } = {}) {
  let lastError = null
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const payload = await createChatCompletion({
        model: DEFAULT_OPENAI_MODEL,
        response_format: { type: 'json_object' },
        messages: [{ role: 'user', content: prompt }],
      })
      const text = getAssistantContent(payload)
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

export { researchJson } from './responses.js'

/** OpenAI Chat Completions client that returns parsed JSON. */

import { appendFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { ROOT } from './util.mjs'

// One line per call in output/llm-usage.jsonl (the same log as the Python pipeline): step, model, tokens.
const USAGE_LOG = join(ROOT, 'output', 'llm-usage.jsonl')
function logUsage(model, usage = {}) {
  const line = {
    at: new Date().toISOString().slice(0, 19),
    step: basename(process.argv[1] || '?').replace(/\.mjs$/, ''),
    model,
    input: usage.prompt_tokens || 0,
    cached: usage.prompt_tokens_details?.cached_tokens || 0,
    output: usage.completion_tokens || 0,
    reasoning: usage.completion_tokens_details?.reasoning_tokens || 0,
  }
  try {
    appendFileSync(USAGE_LOG, `${JSON.stringify(line)}\n`)
  } catch {
    // the log never stops a run
  }
}

const CHAT_URL = 'https://api.openai.com/v1/chat/completions'
const RETRYABLE = new Set([429, 500, 502, 503, 504])

export const feedModel = () => process.env.FEED_MODEL || process.env.OPENAI_MODEL || 'gpt-5.6-luna'

/**
 * One JSON-mode call. effort: the model's reasoning effort (none, low, medium, high, xhigh); unset is the model's
 * default. The zip finder's screening uses low (tested on 150 pages, 2026-12-04: within the model's own variation).
 */
export async function completeJson(prompt, { retries = 2, effort = '' } = {}) {
  const key = process.env.OPENAI_API_KEY || process.env.VITE_OPENAI_API_KEY
  if (!key) throw new Error('Missing VITE_OPENAI_API_KEY (or OPENAI_API_KEY) in the repo .env')

  for (let attempt = 0; ; attempt += 1) {
    try {
      const res = await fetch(CHAT_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: feedModel(),
          response_format: { type: 'json_object' },
          messages: [{ role: 'user', content: prompt }],
          ...(effort ? { reasoning_effort: effort } : {}),
        }),
      })
      const payload = await res.json().catch(() => ({}))
      if (!res.ok) {
        const error = new Error(payload?.error?.message || `OpenAI failed (${res.status})`)
        error.retryable = RETRYABLE.has(res.status)
        throw error
      }
      logUsage(payload.model || feedModel(), payload.usage)
      return JSON.parse(payload?.choices?.[0]?.message?.content ?? '')
    } catch (error) {
      const retryable = error.retryable || error instanceof SyntaxError
      if (!retryable || attempt >= retries) throw error
      await new Promise((done) => setTimeout(done, 1200 * 2 ** attempt))
    }
  }
}

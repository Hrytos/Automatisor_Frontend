import { requireEnv } from './env.js'

/** Same default the app uses (src/lib/openaiModel.js). */
export const DEFAULT_MODEL = process.env.ICP_MODEL || 'gpt-5.6-luna'

/**
 * Thinking budget, sent only when set. Unset means the model's own default (medium).
 *
 * Reasoning tokens bill at the OUTPUT rate, not the input rate — so this is the one knob that
 * moves cost without touching the prompt. Measured on two real ranking batches: medium spends
 * ~1.6k reasoning tokens, high ~8.7k, xhigh ~19k. Input is identical at every level, and input
 * is most of the bill, so the total only moves 1.5x-2.2x.
 *
 *   ICP_REASONING_EFFORT=high node experiment/run.js "..."
 */
export const REASONING_EFFORT = process.env.ICP_REASONING_EFFORT || '' 

const OPENAI_URL = 'https://api.openai.com/v1/chat/completions'

/** Running token spend for the whole process, printed in the run summary. */
export const usage = { calls: 0, promptTokens: 0, cachedTokens: 0, completionTokens: 0, reasoningTokens: 0, truncated: 0 }

export function resetUsage() {
  usage.calls = 0
  usage.promptTokens = 0
  usage.cachedTokens = 0
  usage.completionTokens = 0
  usage.reasoningTokens = 0
  usage.truncated = 0
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function isRetryable(status, message) {
  if ([429, 500, 502, 503, 504].includes(status)) return true
  return /rate limit|overloaded|temporarily unavailable|timeout/i.test(String(message || ''))
}

/**
 * One JSON-mode chat completion, with the same retry posture as
 * src/lib/openaiClient.js. Returns the parsed object.
 */
/**
 * Accepts either a single prompt string or a full messages array, so a run can be
 * a sequence of independent calls or one continuing conversation.
 */
export async function completeJson(promptOrMessages, { model = DEFAULT_MODEL, attempts = 4 } = {}) {
  const key = requireEnv('VITE_OPENAI_API_KEY')
  const messages = Array.isArray(promptOrMessages)
    ? promptOrMessages
    : [{ role: 'user', content: promptOrMessages }]
  const body = {
    model,
    response_format: { type: 'json_object' },
    messages,
    ...(REASONING_EFFORT ? { reasoning_effort: REASONING_EFFORT } : {}),
  }

  let lastError
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let res
    try {
      res = await fetch(OPENAI_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    } catch (err) {
      lastError = err
      if (attempt === attempts) break
      await sleep(500 * 2 ** (attempt - 1))
      continue
    }

    const payload = await res.json().catch(() => ({}))
    if (!res.ok) {
      const message = payload?.error?.message || `HTTP ${res.status}`
      lastError = new Error(message)
      if (!isRetryable(res.status, message) || attempt === attempts) break
      await sleep(500 * 2 ** (attempt - 1))
      continue
    }

    usage.calls += 1
    usage.promptTokens += payload?.usage?.prompt_tokens || 0
    usage.completionTokens += payload?.usage?.completion_tokens || 0
    // Repeated prefixes are served from cache. Counting them separately keeps cost
    // comparisons honest: raw prompt_tokens overstates what a repeated corpus costs.
    usage.cachedTokens += payload?.usage?.prompt_tokens_details?.cached_tokens || 0
    // Billed as output. Tracked separately so a run can say what the thinking cost.
    usage.reasoningTokens += payload?.usage?.completion_tokens_details?.reasoning_tokens || 0

    // A truncated response still parses as JSON if the model closed its braces,
    // so sites simply go missing with no error. Surface it instead.
    const finish = payload?.choices?.[0]?.finish_reason
    if (finish && finish !== 'stop') {
      usage.truncated += 1
      console.warn(`[openai] response ended with finish_reason="${finish}" — output may be incomplete`)
    }

    const text = payload?.choices?.[0]?.message?.content ?? ''
    try {
      return JSON.parse(text)
    } catch {
      lastError = new Error(`Model returned non-JSON: ${String(text).slice(0, 200)}`)
      if (attempt === attempts) break
    }
  }
  throw lastError || new Error('OpenAI call failed')
}

/** Cheap, consistent token estimate — used for budgeting, not billing. */
export function estimateTokens(text) {
  return Math.ceil(String(text || '').length / 4)
}

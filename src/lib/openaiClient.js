import { supabase, supabaseConfigError } from './supabaseClient.js'
import { withOpenAiSlot } from './openAiSlot.js'
import { getLambdaChatUrl, getLambdaResponsesUrl } from './lambdaApi.js'
import {
  isOpenAiCreditsExhausted,
  isOpenAiPaused,
  noteOpenAiError,
  waitForOpenAiIfPaused,
} from './openAiRateLimit.js'

const OPENAI_CHAT_URL = 'https://api.openai.com/v1/chat/completions'
const OPENAI_RESPONSES_URL = 'https://api.openai.com/v1/responses'
const PROXY_RETRY_OPTS = { retries: 1, baseDelayMs: 4000 }

function proxyMode() {
  const mode = String(import.meta.env.VITE_OPENAI_PROXY || '').trim().toLowerCase()
  if (mode === 'direct') return 'direct'
  if (mode === 'lambda') return 'lambda'
  if (mode === 'supabase') return 'supabase'
  if (import.meta.env.PROD) {
    if (import.meta.env.VITE_OPENAI_LAMBDA_URL) return 'lambda'
    return 'supabase'
  }
  return 'direct'
}

async function authHeader() {
  if (supabaseConfigError || !supabase) {
    throw new Error(
      supabaseConfigError ||
        'Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.',
    )
  }
  const { data, error } = await supabase.auth.getSession()
  if (error) throw error
  const token = data.session?.access_token
  if (!token) {
    throw new Error('Sign in required for AI requests')
  }
  return `Bearer ${token}`
}

async function directChatCompletion(body) {
  const key = import.meta.env.VITE_OPENAI_API_KEY
  if (!key) {
    throw new Error('Missing VITE_OPENAI_API_KEY in .env.local (dev direct mode only)')
  }

  return openAiWithRetry(
    OPENAI_CHAT_URL,
    {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body,
    { label: 'OpenAI chat' },
  )
}

async function directResponse(body) {
  const key = import.meta.env.VITE_OPENAI_API_KEY
  if (!key) {
    throw new Error('Missing VITE_OPENAI_API_KEY in .env.local (dev direct mode only)')
  }

  return openAiWithRetry(
    OPENAI_RESPONSES_URL,
    {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body,
    { label: 'OpenAI responses' },
  )
}

function isRetryableOpenAiError(status, message) {
  if (status === 429 || status === 503 || status === 502 || status === 504) return true
  return /rate limit|overloaded|temporarily unavailable|timeout/i.test(String(message || ''))
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

async function requestOpenAiJson(url, headers, body, label = 'OpenAI') {
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })

  const payload = await res.json().catch(() => ({}))
  if (!res.ok) {
    const message = payload?.error?.message || `${label} request failed (${res.status})`
    const err = new Error(message)
    err.status = res.status
    err.code = payload?.error?.code || payload?.error?.type || null
    if (err.code === 'insufficient_quota') {
      err.status = 402
    }
    err.retryable = isRetryableOpenAiError(res.status, message) && err.status !== 402
    throw err
  }
  return payload
}

async function openAiWithRetry(url, headers, body, { retries = 3, baseDelayMs = 1200, label = 'OpenAI' } = {}) {
  await waitForOpenAiIfPaused()
  let lastErr = null
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await requestOpenAiJson(url, headers, body, label)
    } catch (err) {
      lastErr = err
      if (noteOpenAiError(err)) {
        throw err
      }
      if (!err?.retryable || attempt >= retries) throw err
      await sleep(baseDelayMs * 2 ** attempt)
    }
  }
  throw lastErr
}

async function lambdaChatCompletion(body) {
  const url = getLambdaChatUrl()
  if (!url) {
    throw new Error('Missing VITE_OPENAI_LAMBDA_URL. Deploy the Lambda proxy first.')
  }

  const authorization = await authHeader()

  try {
    return await withOpenAiSlot(() =>
      openAiWithRetry(
        url,
        {
          Authorization: authorization,
          'Content-Type': 'application/json',
        },
        body,
        { ...PROXY_RETRY_OPTS, label: 'OpenAI chat' },
      ),
    )
  } catch (err) {
    noteOpenAiError(err)
    if (isOpenAiCreditsExhausted()) {
      const wrapped = new Error('OpenAI credits are exhausted. Add billing credits to resume AI processing.')
      wrapped.status = 402
      throw wrapped
    }
    if (err?.status === 503 || err?.status === 429) {
      const wrapped = new Error(
        'OpenAI is temporarily overloaded. Wait a moment and try again.',
      )
      wrapped.status = err.status
      throw wrapped
    }
    throw err
  }
}

async function supabaseChatCompletion(body) {
  if (supabaseConfigError || !supabase) {
    throw new Error(
      supabaseConfigError ||
        'Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.',
    )
  }

  const { data, error } = await withOpenAiSlot(() =>
    supabase.functions.invoke('openai-chat', { body }),
  )
  if (error) {
    const message =
      typeof error === 'object' && error?.message
        ? error.message
        : 'OpenAI proxy request failed. Deploy the openai-chat Supabase Edge Function.'
    throw new Error(message)
  }

  if (data?.error?.message) {
    throw new Error(data.error.message)
  }

  return data
}

async function lambdaResponse(body) {
  const url = getLambdaResponsesUrl()
  if (!url) {
    throw new Error('Missing VITE_OPENAI_LAMBDA_URL. Deploy the Lambda proxy first.')
  }

  const authorization = await authHeader()

  return withOpenAiSlot(() =>
    openAiWithRetry(
      url,
      {
        Authorization: authorization,
        'Content-Type': 'application/json',
      },
      body,
      { ...PROXY_RETRY_OPTS, label: 'OpenAI responses' },
    ),
  )
}

/** Forward a chat/completions body to OpenAI (direct in dev, Lambda or Supabase in prod). */
export async function createChatCompletion(body) {
  if (isOpenAiCreditsExhausted()) {
    const err = new Error('OpenAI credits are exhausted. Add billing credits to resume AI processing.')
    err.status = 402
    throw err
  }
  if (isOpenAiPaused()) {
    const err = new Error('OpenAI rate limit — backing off before retrying.')
    err.status = 429
    err.retryable = true
    throw err
  }
  const mode = proxyMode()
  if (mode === 'lambda') return lambdaChatCompletion(body)
  if (mode === 'supabase') return supabaseChatCompletion(body)
  return directChatCompletion(body)
}

/** Forward a /v1/responses body (web_search onboarding steps 1–2). */
export async function createResponse(body) {
  const mode = proxyMode()
  if (mode === 'lambda') return lambdaResponse(body)
  if (mode === 'supabase') {
    throw new Error('Responses API is not available via Supabase proxy. Use VITE_OPENAI_PROXY=lambda or direct.')
  }
  return directResponse(body)
}

export function getAssistantContent(payload) {
  return payload?.choices?.[0]?.message?.content ?? ''
}

import { supabase, supabaseConfigError } from './supabaseClient.js'
import { withOpenAiSlot } from './openAiSlot.js'

const OPENAI_CHAT_URL = 'https://api.openai.com/v1/chat/completions'
const PROXY_RETRY_OPTS = { retries: 5, baseDelayMs: 2000 }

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

  return chatCompletionWithRetry(OPENAI_CHAT_URL, {
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
  }, body)
}

function isRetryableOpenAiError(status, message) {
  if (status === 429 || status === 503 || status === 502 || status === 504) return true
  return /rate limit|overloaded|temporarily unavailable|timeout/i.test(String(message || ''))
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

async function requestChatCompletion(url, headers, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })

  const payload = await res.json().catch(() => ({}))
  if (!res.ok) {
    const message = payload?.error?.message || `OpenAI request failed (${res.status})`
    const err = new Error(message)
    err.status = res.status
    err.retryable = isRetryableOpenAiError(res.status, message)
    throw err
  }
  return payload
}

async function chatCompletionWithRetry(url, headers, body, { retries = 3, baseDelayMs = 1200 } = {}) {
  let lastErr = null
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await requestChatCompletion(url, headers, body)
    } catch (err) {
      lastErr = err
      if (!err?.retryable || attempt >= retries) throw err
      await sleep(baseDelayMs * 2 ** attempt)
    }
  }
  throw lastErr
}

async function lambdaChatCompletion(body) {
  const url = String(import.meta.env.VITE_OPENAI_LAMBDA_URL || '').trim()
  if (!url) {
    throw new Error('Missing VITE_OPENAI_LAMBDA_URL. Deploy the Lambda proxy first.')
  }

  const authorization = await authHeader()

  try {
    return await withOpenAiSlot(() =>
      chatCompletionWithRetry(
        url,
        {
          Authorization: authorization,
          'Content-Type': 'application/json',
        },
        body,
        PROXY_RETRY_OPTS,
      ),
    )
  } catch (err) {
    if (err?.status === 503 || err?.status === 429) {
      throw new Error(
        'OpenAI is temporarily overloaded. Wait a moment and try again.',
      )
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

/** Forward a chat/completions body to OpenAI (direct in dev, Lambda or Supabase in prod). */
export async function createChatCompletion(body) {
  const mode = proxyMode()
  if (mode === 'lambda') return lambdaChatCompletion(body)
  if (mode === 'supabase') return supabaseChatCompletion(body)
  return directChatCompletion(body)
}

export function getAssistantContent(payload) {
  return payload?.choices?.[0]?.message?.content ?? ''
}

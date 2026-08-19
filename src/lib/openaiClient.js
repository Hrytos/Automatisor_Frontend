import { supabase, supabaseConfigError } from './supabaseClient.js'

const OPENAI_CHAT_URL = 'https://api.openai.com/v1/chat/completions'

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

  const res = await fetch(OPENAI_CHAT_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })

  const payload = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(payload?.error?.message || `OpenAI request failed (${res.status})`)
  }
  return payload
}

async function lambdaChatCompletion(body) {
  const url = String(import.meta.env.VITE_OPENAI_LAMBDA_URL || '').trim()
  if (!url) {
    throw new Error('Missing VITE_OPENAI_LAMBDA_URL. Deploy the Lambda proxy first.')
  }

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: await authHeader(),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })

  const payload = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(payload?.error?.message || `OpenAI proxy failed (${res.status})`)
  }
  return payload
}

async function supabaseChatCompletion(body) {
  if (supabaseConfigError || !supabase) {
    throw new Error(
      supabaseConfigError ||
        'Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.',
    )
  }

  const { data, error } = await supabase.functions.invoke('openai-chat', { body })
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

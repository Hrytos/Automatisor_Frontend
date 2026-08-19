import { supabase, supabaseConfigError } from './supabaseClient.js'

const OPENAI_CHAT_URL = 'https://api.openai.com/v1/chat/completions'

function shouldUseSupabaseProxy() {
  const mode = String(import.meta.env.VITE_OPENAI_PROXY || '').trim().toLowerCase()
  if (mode === 'direct') return false
  if (mode === 'supabase') return true
  // OpenAI blocks browser CORS — production must proxy server-side.
  return import.meta.env.PROD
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

async function proxyChatCompletion(body) {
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

/** Forward a chat/completions body to OpenAI (direct in dev, Supabase Edge Function in prod). */
export async function createChatCompletion(body) {
  if (shouldUseSupabaseProxy()) {
    return proxyChatCompletion(body)
  }
  return directChatCompletion(body)
}

export function getAssistantContent(payload) {
  return payload?.choices?.[0]?.message?.content ?? ''
}

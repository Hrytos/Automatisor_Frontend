import { createClient } from '@supabase/supabase-js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

function readParam(search, hash, key) {
  return hash.get(key) || search.get(key) || ''
}

function readAuthCallback() {
  if (typeof window === 'undefined') {
    return { errorDescription: '' }
  }
  const search = new URLSearchParams(window.location.search)
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''))
  return {
    errorDescription: readParam(search, hash, 'error_description').trim(),
  }
}

function stripAuthCallbackError() {
  if (typeof window === 'undefined') return
  const url = new URL(window.location.href)
  let changed = false
  for (const key of ['error', 'error_description', 'error_code']) {
    if (url.searchParams.has(key)) {
      url.searchParams.delete(key)
      changed = true
    }
  }
  const hash = new URLSearchParams(url.hash.replace(/^#/, ''))
  for (const key of ['error', 'error_description', 'error_code']) {
    if (hash.has(key)) {
      hash.delete(key)
      changed = true
    }
  }
  if (!changed) return
  const query = url.searchParams.toString()
  const nextHash = hash.toString()
  window.history.replaceState(
    window.history.state,
    '',
    `${url.pathname}${query ? `?${query}` : ''}${nextHash ? `#${nextHash}` : ''}`,
  )
}

function stripSetPasswordFlag() {
  if (typeof window === 'undefined') return
  const url = new URL(window.location.href)
  if (!url.searchParams.has('setPassword')) return
  url.searchParams.delete('setPassword')
  const query = url.searchParams.toString()
  window.history.replaceState({}, '', `${url.pathname}${query ? `?${query}` : ''}${url.hash}`)
}

const authCallbackAtLoad = readAuthCallback()
let authCallbackError = authCallbackAtLoad.errorDescription
// Drop the error from the URL before the auth client reads it, so a failed
// link cannot be replayed on every load. Old approval links used ?setPassword=1.
stripAuthCallbackError()
stripSetPasswordFlag()

/** Supabase confirm/recovery errors from this page load, once. */
export function consumeAuthCallbackError() {
  const message = authCallbackError
  authCallbackError = ''
  return message
}

const isValidHttpUrl = (value) => {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

function jwtRole(key) {
  if (!key) return ''
  try {
    return JSON.parse(atob(key.split('.')[1] || ''))?.role || ''
  } catch {
    return ''
  }
}

const serviceRoleInBrowser = jwtRole(supabaseAnonKey) === 'service_role'

export const supabaseConfigError = serviceRoleInBrowser
  ? 'VITE_SUPABASE_ANON_KEY is the service_role secret. Use the anon public key (Supabase → Project Settings → API → anon). The service_role key belongs in backend/.env only.'
  : !supabaseUrl || !supabaseAnonKey
    ? 'Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY in frontend/.env.local'
    : !isValidHttpUrl(supabaseUrl)
      ? 'VITE_SUPABASE_URL must be a valid https:// URL (e.g. https://xxxx.supabase.co). Update frontend/.env.local and restart npm run dev.'
      : null

export const supabase = supabaseConfigError
  ? null
  : createClient(supabaseUrl, supabaseAnonKey)

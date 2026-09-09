import { createClient } from '@supabase/supabase-js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

const AUTH_CALLBACK_TYPES = new Set(['invite', 'recovery', 'signup', 'magiclink', 'email'])
const PASSWORD_SETUP_CALLBACK_TYPES = new Set(['invite', 'recovery'])

function readAuthCallback() {
  if (typeof window === 'undefined') {
    return { setPassword: false, fromAuthLink: false, isPasswordSetupLink: false }
  }
  const search = new URLSearchParams(window.location.search)
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''))
  const type = hash.get('type') || search.get('type')
  const fromAuthLink = Boolean(
    hash.get('access_token') ||
      hash.get('refresh_token') ||
      search.get('code') ||
      AUTH_CALLBACK_TYPES.has(type),
  )
  return {
    setPassword: search.get('setPassword') === '1',
    fromAuthLink,
    isPasswordSetupLink: fromAuthLink && PASSWORD_SETUP_CALLBACK_TYPES.has(type),
  }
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
// Approval links use ?setPassword=1; forgot-password uses type=recovery in the hash.
let pendingPasswordSetup =
  authCallbackAtLoad.fromAuthLink &&
  (authCallbackAtLoad.setPassword || authCallbackAtLoad.isPasswordSetupLink)
stripSetPasswordFlag()

/** True once if this page load came from an invite/recovery link. */
export function consumePendingPasswordSetup() {
  const pending = pendingPasswordSetup
  pendingPasswordSetup = false
  return pending
}

const isValidHttpUrl = (value) => {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

export const supabaseConfigError =
  !supabaseUrl || !supabaseAnonKey
    ? 'Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY in .env.local'
    : !isValidHttpUrl(supabaseUrl)
      ? 'VITE_SUPABASE_URL must be a valid https:// URL (e.g. https://xxxx.supabase.co). Update .env.local and restart npm run dev.'
      : null

export const supabase = supabaseConfigError
  ? null
  : createClient(supabaseUrl, supabaseAnonKey)

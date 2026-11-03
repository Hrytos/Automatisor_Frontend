import { createClient } from '@supabase/supabase-js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

const AUTH_CALLBACK_TYPES = new Set(['invite', 'recovery', 'signup', 'magiclink', 'email'])
const PASSWORD_SETUP_CALLBACK_TYPES = new Set(['invite', 'recovery'])

function readParam(search, hash, key) {
  return hash.get(key) || search.get(key) || ''
}

function readAuthCallback() {
  if (typeof window === 'undefined') {
    return { setPassword: false, fromAuthLink: false, isPasswordSetupLink: false, errorDescription: '' }
  }
  const search = new URLSearchParams(window.location.search)
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''))
  const type = readParam(search, hash, 'type')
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
// Approval links use ?setPassword=1; forgot-password uses type=recovery in the hash.
let pendingPasswordSetup =
  authCallbackAtLoad.fromAuthLink &&
  (authCallbackAtLoad.setPassword || authCallbackAtLoad.isPasswordSetupLink)
let authCallbackError = authCallbackAtLoad.errorDescription
// Drop the error from the URL before the auth client reads it, so a failed
// confirm link cannot be replayed on every load.
stripAuthCallbackError()
stripSetPasswordFlag()

/** Supabase confirm/recovery errors from this page load, once. */
export function consumeAuthCallbackError() {
  const message = authCallbackError
  authCallbackError = ''
  return message
}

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

function warnIfServiceRoleInBrowser(key) {
  if (typeof window === 'undefined' || !key) return
  try {
    const payload = JSON.parse(atob(key.split('.')[1] || ''))
    if (payload?.role === 'service_role') {
      console.error(
        '[supabase] VITE_SUPABASE_ANON_KEY decodes as service_role, not anon. ' +
          'The browser must use the anon public key (Dashboard → Project Settings → API → anon). ' +
          'That is correct even when RLS is off — service_role belongs in server secrets only (edge functions, local scripts). ' +
          'Auth signup/confirm emails will misbehave with service_role in the client. Rotate the service_role secret if it was ever shipped in a frontend bundle.',
      )
    }
  } catch {
    // ignore
  }
}

export const supabase = supabaseConfigError
  ? null
  : (warnIfServiceRoleInBrowser(supabaseAnonKey), createClient(supabaseUrl, supabaseAnonKey))

import { supabase } from './supabaseClient.js'

/** PostgREST / GoTrue messages when the attached user JWT is unusable. */
export function isAuthTokenError(message) {
  return /jwt expired|invalid jwt|pgrst301|jwt cryptographic/i.test(String(message || ''))
}

/**
 * Try refresh once; if that fails, drop only local session storage so anon RPCs work again.
 * Returns true when refresh succeeded.
 */
export async function recoverAuthTokenOnce() {
  if (!supabase) return false
  const { error: refreshErr } = await supabase.auth.refreshSession()
  if (!refreshErr) return true
  await supabase.auth.signOut({ scope: 'local' })
  return false
}

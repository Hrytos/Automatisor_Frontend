import { supabase } from '../lib/supabaseClient.js'
import { clearAbmUserCache } from '../lib/abmUser.js'
import { clearTeamIdCache } from '../lib/teamId.js'
import { clearSelectedWorkspace } from '../lib/workspaceContext.js'
import { capture, resetAnalytics } from '../lib/analytics.js'
import { clearSentryUser } from '../lib/sentry.js'
import { resetCrispIfIdentified } from '../lib/crisp.js'

function clearTenancyCaches() {
  clearAbmUserCache()
  clearTeamIdCache()
  clearSelectedWorkspace()
}

function authErrorMessage(error) {
  const message = String(error?.message || '').trim()
  if (/rate limit|too many requests|only request this after|security purposes/i.test(message)) {
    return 'Wait a minute before requesting another code.'
  }
  if (/token has expired|invalid token|otp/i.test(message)) {
    return 'That code is invalid or expired. Request a new one.'
  }
  return message || 'Something went wrong. Try again.'
}

/**
 * Email a 6-digit sign-in code. Do not pass emailRedirectTo — that adds a one-click link.
 * shouldCreateUser is true only when lookup_user_access says no auth.users row exists.
 */
export async function sendEmailOtp(email, { shouldCreateUser = false } = {}) {
  const { error } = await supabase.auth.signInWithOtp({
    email: email.trim(),
    options: { shouldCreateUser },
  })
  if (error) throw new Error(authErrorMessage(error))
}

/** Turn the emailed code into a session. Caller marks automatisor_user.email_verified after this. */
export async function verifyEmailOtp(email, token) {
  const { data, error } = await supabase.auth.verifyOtp({
    email: email.trim(),
    token: String(token || '').trim(),
    type: 'email',
  })
  if (error) throw new Error(authErrorMessage(error))
  clearTenancyCaches()
  return data.session
}

export async function getSession() {
  if (!supabase) return null
  const { data, error } = await supabase.auth.getSession()
  if (error) throw error
  return data.session
}

export function onAuthStateChange(callback) {
  if (!supabase) return { unsubscribe() {} }
  const {
    data: { subscription },
  } = supabase.auth.onAuthStateChange((event, session) => {
    // Do not clear tenancy caches on every null session payload — spurious SIGNED_OUT during
    // sign-in replacement was wiping state after successful token 200. signOut() / signIn() clear explicitly.
    if (event === 'SIGNED_OUT' && !session) {
      resetAnalytics()
      clearSentryUser()
      resetCrispIfIdentified()
    }
    callback(session, event)
  })
  return subscription
}

export async function signOut(options) {
  capture('user logged out')
  resetAnalytics()
  clearSentryUser()
  resetCrispIfIdentified()
  clearTenancyCaches()
  const { error } = await supabase.auth.signOut(options)
  if (error) throw error
}

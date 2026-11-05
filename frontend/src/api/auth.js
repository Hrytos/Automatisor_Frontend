import { supabase } from '../lib/supabaseClient.js'
import { clearAbmUserCache } from '../lib/abmUser.js'
import { clearPendingPasswordSetup } from '../lib/pendingPasswordSetup.js'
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

function isAlreadyRegisteredError(error) {
  return /already registered|already been registered|user already registered/i.test(
    String(error?.message || ''),
  )
}

export function isEmailNotConfirmedError(error) {
  return /email not confirmed/i.test(String(error?.message || ''))
}

function authRedirectTo() {
  if (typeof window === 'undefined') return undefined
  return `${window.location.origin}/`
}

function authErrorMessage(error) {
  const message = String(error?.message || '').trim()
  if (isAlreadyRegisteredError(error)) {
    return 'This email already has a login. Sign in with your password.'
  }
  if (/invalid login credentials|invalid credentials/i.test(message)) {
    return 'Incorrect email or password.'
  }
  if (isEmailNotConfirmedError(error)) {
    return 'Confirm your email first. We sent a link to your work inbox.'
  }
  return message || 'Something went wrong. Try again.'
}

export async function signUpWithPassword(email, password) {
  const { data, error } = await supabase.auth.signUp({
    email: email.trim(),
    password,
    options: { emailRedirectTo: authRedirectTo() },
  })
  if (error) throw new Error(authErrorMessage(error))
  clearTenancyCaches()
  return data
}

async function signInExistingForRequest(email, password) {
  try {
    return await signInWithPassword(email, password)
  } catch (err) {
    if (isEmailNotConfirmedError(err)) throw err
    throw new Error(
      'This email already has a login. Use the password you already set for Automatisor, not a new one.',
    )
  }
}

/**
 * New Auth user (confirmation link, usually no session), or sign in when
 * this work email already has a login.
 */
export async function requestAccessWithPassword(email, password) {
  const trimmed = email.trim()
  const { data, error } = await supabase.auth.signUp({
    email: trimmed,
    password,
    options: { emailRedirectTo: authRedirectTo() },
  })

  if (error && isAlreadyRegisteredError(error)) {
    const session = await signInExistingForRequest(trimmed, password)
    return { session, needsEmailConfirmation: false }
  }
  if (error) throw new Error(authErrorMessage(error))

  if (data.session) {
    clearTenancyCaches()
    return { session: data.session, needsEmailConfirmation: false }
  }

  const alreadyHasLogin = data.user && !(data.user.identities || []).length
  if (alreadyHasLogin) {
    try {
      const session = await signInExistingForRequest(trimmed, password)
      return { session, needsEmailConfirmation: false }
    } catch (err) {
      if (isEmailNotConfirmedError(err)) {
        return { session: null, needsEmailConfirmation: true }
      }
      throw err
    }
  }

  return { session: data.session || null, needsEmailConfirmation: !data.session }
}

export async function resendSignupConfirmation(email) {
  const { error } = await supabase.auth.resend({
    type: 'signup',
    email: email.trim(),
    options: { emailRedirectTo: authRedirectTo() },
  })
  if (error) throw new Error(authErrorMessage(error))
}

export async function sendPasswordReset(email) {
  const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
    redirectTo: authRedirectTo(),
  })
  if (error) throw new Error(authErrorMessage(error))
}

export async function updatePassword(password) {
  const { error } = await supabase.auth.updateUser({ password })
  if (error) throw new Error(authErrorMessage(error))
}

export async function signInWithPassword(email, password) {
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim(),
    password,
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
  clearPendingPasswordSetup()
  const { error } = await supabase.auth.signOut(options)
  if (error) throw error
}

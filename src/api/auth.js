import { supabase } from '../lib/supabaseClient.js'
import { clearAbmUserCache } from '../lib/abmUser.js'
import { clearTeamIdCache } from '../lib/teamId.js'
import { clearSelectedWorkspace } from '../lib/workspaceContext.js'
import { capture, resetAnalyticsIfIdentified } from '../lib/analytics.js'

function clearTenancyCaches() {
  clearAbmUserCache()
  clearTeamIdCache()
  clearSelectedWorkspace()
}

function authErrorMessage(error) {
  const message = String(error?.message || '').trim()
  if (/already registered|already been registered|user already registered/i.test(message)) {
    return 'This email already has a login. Sign in with your password. If you have not set one yet, wait until Auth users are reset, then sign up.'
  }
  if (/invalid login credentials|invalid credentials/i.test(message)) {
    return 'Incorrect email or password.'
  }
  if (/email not confirmed/i.test(message)) {
    return 'This email is not confirmed. In Supabase Auth, turn Confirm email off, or confirm the address and try again.'
  }
  return message || 'Something went wrong. Try again.'
}

export async function signUpWithPassword(email, password) {
  const { data, error } = await supabase.auth.signUp({
    email: email.trim(),
    password,
  })
  if (error) throw new Error(authErrorMessage(error))
  if (!data.session) {
    throw new Error(
      'Sign up did not return a session. In Supabase Authentication → Providers → Email, turn Confirm email off.',
    )
  }
  clearTenancyCaches()
  return data.session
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
  const { data, error } = await supabase.auth.getSession()
  if (error) throw error
  return data.session
}

export function onAuthStateChange(callback) {
  const {
    data: { subscription },
  } = supabase.auth.onAuthStateChange((_event, session) => {
    if (!session) {
      resetAnalyticsIfIdentified()
      clearTenancyCaches()
    }
    callback(session)
  })
  return subscription
}

export async function signOut() {
  capture('user logged out')
  resetAnalyticsIfIdentified()
  clearTenancyCaches()
  const { error } = await supabase.auth.signOut()
  if (error) throw error
}

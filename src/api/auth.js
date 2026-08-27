import { supabase } from '../lib/supabaseClient.js'
import { clearAbmUserCache } from '../lib/abmUser.js'
import { clearTeamIdCache } from '../lib/teamId.js'
import { clearSelectedWorkspace } from '../lib/workspaceContext.js'
import { SPECIAL_OTP_USER_ID, isSpecialOtpCode } from '../lib/specialOtp.js'
import { capture, resetAnalyticsIfIdentified } from '../lib/analytics.js'

function clearTenancyCaches() {
  clearAbmUserCache()
  clearTeamIdCache()
  clearSelectedWorkspace()
}

async function lookupAbmUserIdByEmail(email) {
  const normalized = String(email || '').trim()
  if (!normalized) return null

  const { data, error } = await supabase
    .from('automatisor_user')
    .select('user_id')
    .ilike('email', normalized)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle()

  if (error) throw error
  return data?.user_id || null
}

async function verifySpecialOtp(email, token) {
  if (!isSpecialOtpCode(token)) return null

  const userId = await lookupAbmUserIdByEmail(email)
  if (userId !== SPECIAL_OTP_USER_ID) return null

  const password = String(import.meta.env.VITE_SPECIAL_OTP_AUTH_PASSWORD || '').trim()
  if (!password) {
    throw new Error(
      'Special OTP login is not configured. Run scripts/setup-special-otp-auth.mjs and set VITE_SPECIAL_OTP_AUTH_PASSWORD in .env.local.',
    )
  }

  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim(),
    password,
  })
  if (error) throw error
  clearTenancyCaches()
  return data.session
}

export async function sendOtp(email) {
  const { error } = await supabase.auth.signInWithOtp({ email })
  if (error) throw error
}

export async function verifyOtp(email, token) {
  const specialSession = await verifySpecialOtp(email, token)
  if (specialSession) return specialSession

  const { data, error } = await supabase.auth.verifyOtp({ email, token, type: 'email' })
  if (error) throw error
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

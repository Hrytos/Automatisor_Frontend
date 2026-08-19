import { supabase } from '../lib/supabaseClient.js'
import { clearAbmUserCache } from '../lib/abmUser.js'
import { clearTeamIdCache } from '../lib/teamId.js'
import { clearSelectedWorkspace } from '../lib/workspaceContext.js'

function clearTenancyCaches() {
  clearAbmUserCache()
  clearTeamIdCache()
  clearSelectedWorkspace()
}

export async function sendOtp(email) {
  const { error } = await supabase.auth.signInWithOtp({ email })
  if (error) throw error
}

export async function verifyOtp(email, token) {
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
    if (!session) clearTenancyCaches()
    callback(session)
  })
  return subscription
}

export async function signOut() {
  clearTenancyCaches()
  const { error } = await supabase.auth.signOut()
  if (error) throw error
}

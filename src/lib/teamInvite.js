import { supabase } from './supabaseClient.js'

const TEAM_INVITE_TOKEN_KEY = 'automatisor.teamInviteToken'
const TEAM_INVITE_EMAIL_KEY = 'automatisor.teamInviteEmail'

export function storeTeamInvite(token, email) {
  if (typeof sessionStorage === 'undefined') return
  const value = String(token || '').trim()
  const normalizedEmail = String(email || '').trim().toLowerCase()
  if (!value) return
  sessionStorage.setItem(TEAM_INVITE_TOKEN_KEY, value)
  if (normalizedEmail) sessionStorage.setItem(TEAM_INVITE_EMAIL_KEY, normalizedEmail)
}

/** @deprecated use storeTeamInvite */
export function storeTeamInviteToken(token) {
  storeTeamInvite(token, '')
}

export function readTeamInviteToken() {
  if (typeof sessionStorage === 'undefined') return ''
  return sessionStorage.getItem(TEAM_INVITE_TOKEN_KEY) || ''
}

function readTeamInviteEmail() {
  if (typeof sessionStorage === 'undefined') return ''
  return sessionStorage.getItem(TEAM_INVITE_EMAIL_KEY) || ''
}

/** Only redeem when the signed-in Auth email matches the invited email. */
export function readInviteTokenForSession(sessionEmail) {
  const token = readTeamInviteToken()
  const invitedEmail = readTeamInviteEmail()
  const current = String(sessionEmail || '').trim().toLowerCase()
  if (!token || !current) return ''
  if (!invitedEmail || invitedEmail !== current) {
    clearTeamInviteToken()
    return ''
  }
  return token
}

export function clearTeamInviteToken() {
  if (typeof sessionStorage === 'undefined') return
  sessionStorage.removeItem(TEAM_INVITE_TOKEN_KEY)
  sessionStorage.removeItem(TEAM_INVITE_EMAIL_KEY)
}

export async function previewTeamInvite(token) {
  const trimmed = String(token || '').trim()
  if (!trimmed) return null

  const { data, error } = await supabase.rpc('preview_team_invite', { p_token: trimmed })
  if (error) {
    if (/Could not find the function|schema cache/i.test(error.message)) {
      throw new Error('Team invite is not available yet. Run migrate_automatisor_team_invite.sql.')
    }
    throw new Error(error.message)
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  return data
}

async function readFunctionError(error) {
  if (!error) return ''
  try {
    const body = await error.context?.json?.()
    if (body?.error) return body.error
  } catch {
    // Body may already have been consumed.
  }
  return error.message || ''
}

export async function sendTeamInviteForSuperAdmin({ teamId, email }) {
  const { data, error } = await supabase.functions.invoke('super-admin-team-invite', {
    body: {
      teamId: String(teamId || '').trim(),
      email: String(email || '').trim().toLowerCase(),
    },
  })
  const detail = data?.error || (await readFunctionError(error))
  if (error || data?.error) {
    throw new Error(detail || 'Failed to send team invite.')
  }
  return data
}

import { apiPost } from './apiClient.js'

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
  return apiPost('/signup/preview-team-invite', { token: trimmed })
}

export async function sendTeamInviteForSuperAdmin({ teamId, email }) {
  return apiPost('/admin/team-invite', {
    teamId: String(teamId || '').trim(),
    email: String(email || '').trim().toLowerCase(),
  })
}

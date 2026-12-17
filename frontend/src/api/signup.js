import { apiPost } from '../lib/apiClient.js'
import { normalizeCompanyDomain } from '../lib/companyDomain.js'
import { cacheAbmUser } from '../lib/abmUser.js'
import { readInviteTokenForSession, readTeamInviteToken } from '../lib/teamInvite.js'
import { reportError } from '../lib/sentry.js'

export async function findOrgByDomain(domain) {
  const normalized = normalizeCompanyDomain(domain)
  if (!normalized) return null
  return apiPost('/signup/find-org-by-domain', { domain: normalized })
}

/**
 * Create the Automatisor user row after Auth sign-up.
 * Matches org on the company domain the requester typed. Does not create a team.
 */
export async function submitSignupRequest({
  email,
  firstName,
  lastName,
  companyName,
  companyDomain,
  inviteToken,
  city,
  zipCode,
}) {
  const normalizedEmail = String(email || '').trim().toLowerCase()
  const token =
    String(inviteToken || readInviteTokenForSession(normalizedEmail) || readTeamInviteToken() || '').trim() ||
    null
  const result = await apiPost('/signup/submit-request', {
    email: normalizedEmail,
    firstName,
    lastName,
    companyName,
    companyDomain: normalizeCompanyDomain(companyDomain),
    inviteToken: token,
    city: String(city || '').trim(),
    zipCode: String(zipCode || '').trim(),
  })
  if (result?.user) cacheAbmUser(result.user)
  return result
}

/** Post the Slack signup card for this email (works before the user has a session). */
export async function sendRequestReceivedEmail(email) {
  await apiPost('/signup/notify', { email: String(email || '').trim().toLowerCase() })
}

/** After email confirm — create team + seed portfolio (idempotent). Requires JWT. */
export async function provisionSignupTeam({ inviteToken } = {}) {
  const token = String(inviteToken || readTeamInviteToken() || '').trim()
  try {
    return await apiPost('/signup/provision-team', token ? { inviteToken: token } : {})
  } catch (err) {
    reportError(err, { area: 'signup.provision' })
    throw new Error(err?.message || 'Failed to set up your workspace.')
  }
}

export async function listSignupRequests() {
  return (await apiPost('/signup/list-requests')) || []
}

/** Enable access and create a new team for this user. Never joins an existing team. */
export async function approveSignupRequest(userId) {
  const data = await apiPost('/signup/approve', {
    userId,
    redirectTo: typeof window !== 'undefined' ? `${window.location.origin}/` : undefined,
  })
  const user = data?.user
  if (user) cacheAbmUser(user)
  if (data?.emailWarning) {
    return { user, emailWarning: data.emailWarning, alreadyApproved: Boolean(data.alreadyApproved) }
  }
  return { user, alreadyApproved: Boolean(data?.alreadyApproved) }
}

export async function sendApprovalEmail(userId) {
  await apiPost('/signup/approval-email', {
    userId,
    redirectTo: typeof window !== 'undefined' ? `${window.location.origin}/` : undefined,
  })
}

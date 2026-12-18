import { apiPost } from './apiClient.js'
import { userLocationError } from './userLocation.js'

let cachedUser = null
/** Deduplicate concurrent getCurrentAbmUser (Strict Mode, parallel page loads). */
let inflight = null

const USER_SELECT_BASE =
  'user_id, org_id, email, full_name, first_name, last_name, user_verified, access_enabled, email_verified, email_verified_at, created_at'

export const USER_SELECT = `${USER_SELECT_BASE}, signup_policies_ack, city, zip_code`

function normalizeAbmUserRow(row) {
  if (!row) return row
  return {
    ...row,
    signup_policies_ack: Boolean(row.signup_policies_ack),
    city: String(row.city || '').trim(),
    zip_code: String(row.zip_code || '').trim(),
  }
}

export function cacheAbmUser(user) {
  cachedUser = user ? normalizeAbmUserRow(user) : null
}

export async function findUsersByEmail(email) {
  const rows = await apiPost('/users/find-users-by-email', { email })
  return (rows || []).map(normalizeAbmUserRow)
}

/**
 * Current ABM person row (automatisor_user), resolved from the Supabase Auth session email.
 * Cached for the page session. Returns null when Auth exists but no request row yet.
 */
export async function getCurrentAbmUser({ refresh = false } = {}) {
  if (!refresh && cachedUser) return cachedUser
  if (inflight) return inflight

  inflight = apiPost('/users/current')
    .then((user) => {
      cachedUser = user ? normalizeAbmUserRow(user) : null
      maybeSyncSignupSlackCard(cachedUser)
      return cachedUser
    })
    .finally(() => {
      inflight = null
    })

  return inflight
}

/** Always fetch the latest automatisor_user row (bypasses session cache). */
export async function refreshCurrentAbmUser() {
  cachedUser = null
  inflight = null
  return getCurrentAbmUser({ refresh: true })
}

export async function getOrgId() {
  const user = await getCurrentAbmUser()
  if (!user) throw new Error('No Automatisor user for this login.')
  return user.org_id
}

export function clearAbmUserCache() {
  cachedUser = null
  inflight = null
}

/**
 * Pre-auth lookup: whether this email already requested / has an account.
 * { exists, user_verified, access_enabled } or null.
 */
export async function lookupUserAccess(email) {
  const normalized = String(email || '').trim().toLowerCase()
  if (!normalized) return null
  return apiPost('/users/lookup-user-access', { email: normalized }, { auth: false })
}

/**
 * Pre-auth policy gate lookup by email (before the sign-in code).
 * Returns true (verified), false (known unverified), or null (RPC unavailable).
 */
export async function lookupUserVerified(email) {
  const normalized = String(email || '').trim().toLowerCase()
  if (!normalized) return null
  try {
    return await apiPost('/users/lookup-user-verified', { email: normalized }, { auth: false })
  } catch (err) {
    console.warn('[abmUser] lookup-user-verified failed:', err.message)
    return null
  }
}

/**
 * Record policy acceptance (audit row + user_verified) for the signed-in user.
 * IP is captured server-side; pass userAgent and policy versions from the client.
 */
export async function acceptUserPolicies({
  userAgent,
  termsVersion,
  privacyVersion,
  cookiesVersion,
} = {}) {
  const user = await apiPost('/users/accept-user-policies', {
    userAgent,
    termsVersion,
    privacyVersion,
    cookiesVersion,
  })
  cachedUser = user ? normalizeAbmUserRow(user) : null
  inflight = null
  return cachedUser
}

/** Persist policy checkbox at signup (before session / email confirm). */
export async function recordSignupPoliciesAck({
  email,
  userAgent,
  termsVersion,
  privacyVersion,
  cookiesVersion,
} = {}) {
  const normalized = String(email || '')
    .trim()
    .toLowerCase()
  if (!normalized) throw new Error('Email is required to record policy acceptance.')
  return apiPost('/users/record-signup-policies-ack', {
    email: normalized,
    userAgent,
    termsVersion,
    privacyVersion,
    cookiesVersion,
  })
}

/** Window event sent after the person's city and ZIP change (Market Watch loads again). */
export const USER_LOCATION_CHANGED = 'abm:user-location-changed'

/** Save city and ZIP for the signed-in person. Requires scripts/migrate_user_city_zip.sql. */
export async function updateCurrentUserLocation({ city, zipCode } = {}) {
  const locationError = userLocationError(city, zipCode)
  if (locationError) throw new Error(locationError)

  const user = await apiPost('/users/update-current-user-location', {
    city: String(city || '').trim(),
    zipCode: String(zipCode || '').trim(),
  })
  cachedUser = user ? normalizeAbmUserRow(user) : null
  inflight = null
  window.dispatchEvent(new Event(USER_LOCATION_CHANGED))
  return cachedUser
}

/** Mark the signed-in person's inbox as confirmed after a successful email code. Does not send mail. */
export async function markEmailVerified() {
  const user = await apiPost('/users/mark-email-verified')
  cachedUser = user ? normalizeAbmUserRow(user) : null
  inflight = null
  refreshSignupSlackCardQuietly(cachedUser?.user_id)
  return cachedUser
}

const SLACK_CARD_SYNC_PREFIX = 'automatisor.slackCardSynced.'

/** After email_verified, update the signup Slack card (once per browser session per user). */
function maybeSyncSignupSlackCard(user) {
  if (!user?.user_id || !user.access_enabled || !user.email_verified) return
  refreshSignupSlackCardQuietly(user.user_id)
}

function refreshSignupSlackCardQuietly(userId) {
  const key = userId ? `${SLACK_CARD_SYNC_PREFIX}${userId}` : ''
  if (key && typeof sessionStorage !== 'undefined' && sessionStorage.getItem(key) === 'ok') return
  apiPost('/signup/refresh-slack-card')
    .then(() => {
      if (key && typeof sessionStorage !== 'undefined') sessionStorage.setItem(key, 'ok')
    })
    .catch((err) => {
      console.warn('[abmUser] refresh-slack-card failed:', err?.message || err)
    })
}

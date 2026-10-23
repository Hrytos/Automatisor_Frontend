import { isAuthTokenError, recoverAuthTokenOnce } from './authToken.js'
import { supabase } from './supabaseClient.js'

let cachedUser = null
/** Deduplicate concurrent getCurrentAbmUser (Strict Mode, parallel page loads). */
let inflight = null

const USER_SELECT_BASE =
  'user_id, org_id, email, full_name, first_name, last_name, user_verified, access_enabled, email_verified, email_verified_at, onboarding_complete, created_at'

export const USER_SELECT = `${USER_SELECT_BASE}, signup_policies_ack`

/** Set false after PostgREST reports missing column (DB migration not applied yet). */
let signupPoliciesAckColumnAvailable = true

function normalizeAbmUserRow(row) {
  if (!row) return row
  return {
    ...row,
    signup_policies_ack: Boolean(row.signup_policies_ack),
  }
}

export function cacheAbmUser(user) {
  cachedUser = user ? normalizeAbmUserRow(user) : null
}

export async function findUsersByEmail(email) {
  const select = signupPoliciesAckColumnAvailable ? USER_SELECT : USER_SELECT_BASE
  const { data, error } = await supabase
    .from('automatisor_user')
    .select(select)
    .ilike('email', email)
    .order('created_at', { ascending: true })

  if (error) {
    if (signupPoliciesAckColumnAvailable && /signup_policies_ack/i.test(error.message)) {
      signupPoliciesAckColumnAvailable = false
      return findUsersByEmail(email)
    }
    throw new Error(`Failed to load automatisor_user: ${error.message}`)
  }
  return (data || []).map(normalizeAbmUserRow)
}

function pickBestAbmUserRow(matches, email) {
  if (!matches.length) return null
  if (matches.length > 1) {
    console.warn(
      `[abmUser] ${matches.length} automatisor_user rows for ${email}; using oldest access-enabled row.`,
    )
  }
  return matches.find((row) => row.access_enabled) || matches.find((row) => row.user_verified) || matches[0]
}

/** When RLS hides direct SELECT (200 + []), read via SECURITY DEFINER RPC. */
async function loadCurrentAbmUserViaRpc() {
  const { data, error } = await supabase.rpc('get_current_automatisor_user')
  if (error) {
    if (/Could not find the function|schema cache/i.test(error.message)) {
      console.warn(
        '[abmUser] get_current_automatisor_user RPC missing. Run scripts/migrate_get_current_automatisor_user.sql in Supabase.',
      )
      return null
    }
    throw new Error(`Failed to load automatisor_user: ${error.message}`)
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  return normalizeAbmUserRow(data)
}

async function loadCurrentAbmUser() {
  const {
    data: { session },
    error: sessionError,
  } = await supabase.auth.getSession()
  if (sessionError) throw new Error(`Failed to read auth session: ${sessionError.message}`)

  const email = String(session?.user?.email || '')
    .trim()
    .toLowerCase()
  if (!email) {
    throw new Error('Not signed in — no auth email on session.')
  }

  let matches
  try {
    matches = await findUsersByEmail(email)
  } catch (err) {
    if (!isAuthTokenError(err.message)) throw err
    if (!(await recoverAuthTokenOnce())) {
      throw new Error('Session expired. Sign in again.')
    }
    matches = await findUsersByEmail(email)
  }
  const fromTable = pickBestAbmUserRow(matches, email)
  if (fromTable) return fromTable

  const fromRpc = await loadCurrentAbmUserViaRpc()
  if (fromRpc) return fromRpc

  if (matches.length === 0) {
    console.warn(
      `[abmUser] automatisor_user SELECT returned no rows for ${email} (RLS or missing row). lookup_user_access may still show exists=true.`,
    )
  }
  return null
}

/**
 * Current ABM person row (automatisor_user), resolved from the Supabase Auth session email.
 * Cached for the page session. Returns null when Auth exists but no request row yet.
 */
export async function getCurrentAbmUser({ refresh = false } = {}) {
  if (!refresh && cachedUser) return cachedUser
  if (inflight) return inflight

  inflight = loadCurrentAbmUser()
    .then((user) => {
      cachedUser = user
      maybeSyncSignupSlackCard(user)
      return user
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
 * { exists, user_verified, access_enabled } or null if the RPC is missing.
 */
async function lookupUserAccessFromTable(email) {
  const { data, error } = await supabase
    .from('automatisor_user')
    .select('user_verified, access_enabled, email_verified')
    .ilike('email', email)
    .order('created_at', { ascending: true })
    .limit(1)
  if (error || !data?.length) return null
  return {
    exists: true,
    user_verified: Boolean(data[0].user_verified),
    access_enabled: Boolean(data[0].access_enabled),
    email_verified: Boolean(data[0].email_verified),
    auth_login_exists: false,
  }
}

export async function lookupUserAccess(email) {
  const normalized = String(email || '').trim().toLowerCase()
  if (!normalized) return null

  let { data, error } = await supabase.rpc('lookup_user_access', { p_email: normalized })
  if (error && isAuthTokenError(error.message) && (await recoverAuthTokenOnce())) {
    ;({ data, error } = await supabase.rpc('lookup_user_access', { p_email: normalized }))
  }
  if (!error && data && typeof data === 'object' && typeof data.exists === 'boolean') {
    return data
  }
  if (error) console.warn('[abmUser] lookup_user_access RPC failed:', error.message)

  const fromTable = await lookupUserAccessFromTable(normalized)
  if (fromTable) return fromTable

  const { data: exists, error: existsErr } = await supabase.rpc('check_user_exists', {
    p_email: normalized,
  })
  if (!existsErr && exists === true) {
    const verified = await lookupUserVerified(normalized)
    return {
      exists: true,
      user_verified: verified === true,
      access_enabled: verified === true,
      email_verified: verified === true,
    }
  }

  const verified = await lookupUserVerified(normalized)
  if (verified === true) {
    return { exists: true, user_verified: true, access_enabled: true, email_verified: true }
  }
  return { exists: false, user_verified: false, access_enabled: false, email_verified: false }
}

/**
 * Pre-auth policy gate lookup by email (before password sign up / sign in).
 * Returns true (verified), false (known unverified), or null (RPC unavailable).
 */
export async function lookupUserVerified(email) {
  const normalized = String(email || '').trim().toLowerCase()
  if (!normalized) return null

  const { data, error } = await supabase.rpc('check_user_verified', { p_email: normalized })
  if (error) {
    console.warn('[abmUser] check_user_verified RPC failed:', error.message)
    return null
  }
  return Boolean(data)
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
  const user = await getCurrentAbmUser()
  if (!user) throw new Error('No Automatisor user for this login.')

  const { data: rpcData, error: rpcError } = await supabase.rpc('accept_user_policies', {
    p_user_agent: userAgent || null,
    p_terms_version: termsVersion,
    p_privacy_version: privacyVersion,
    p_cookies_version: cookiesVersion,
  })

  if (rpcError) {
    throw new Error(
      `Failed to save policy acceptance: ${rpcError.message}. Run scripts/migrate_policy_acceptance.sql in Supabase.`,
    )
  }
  if (!rpcData?.ok) {
    throw new Error('Failed to save policy acceptance: unexpected server response.')
  }

  cachedUser = null
  inflight = null
  return getCurrentAbmUser({ refresh: true })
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

  const { data, error } = await supabase.rpc('record_signup_policies_ack', {
    p_email: normalized,
    p_user_agent: userAgent || null,
    p_terms_version: termsVersion,
    p_privacy_version: privacyVersion,
    p_cookies_version: cookiesVersion,
  })

  if (error) {
    throw new Error(
      `Failed to record signup policy acceptance: ${error.message}. Run scripts/migrate_signup_policies_ack.sql in Supabase.`,
    )
  }
  if (!data?.ok) {
    throw new Error('Failed to record signup policy acceptance: unexpected server response.')
  }
  return data
}

/** Mark the signed-in person's inbox as confirmed after they click the Auth link. */
export async function markEmailVerified() {
  const user = await getCurrentAbmUser()
  if (!user) throw new Error('No Automatisor user for this login.')
  if (user.email_verified) {
    refreshSignupSlackCardQuietly(user.user_id)
    return user
  }

  const { error: rpcError } = await supabase.rpc('mark_email_verified')
  if (!rpcError) {
    cachedUser = null
    inflight = null
    const refreshed = await getCurrentAbmUser({ refresh: true })
    refreshSignupSlackCardQuietly(refreshed?.user_id || user.user_id)
    return refreshed
  }
  console.warn('[abmUser] mark_email_verified RPC failed:', rpcError.message)

  const now = new Date().toISOString()
  const { data, error } = await supabase
    .from('automatisor_user')
    .update({ email_verified: true, email_verified_at: now, updated_at: now })
    .eq('user_id', user.user_id)
    .select(USER_SELECT)
    .single()

  if (error) throw new Error(`Failed to save email confirmation: ${error.message}`)
  cachedUser = data
  refreshSignupSlackCardQuietly(data.user_id)
  return data
}

const SLACK_CARD_SYNC_PREFIX = 'automatisor.slackCardSynced.'

/** After email_verified, update the signup Slack card (once per browser session per user). */
function maybeSyncSignupSlackCard(user) {
  if (!user?.user_id || !user.access_enabled || !user.email_verified) return
  refreshSignupSlackCardQuietly(user.user_id)
}

function refreshSignupSlackCardQuietly(userId) {
  if (typeof sessionStorage !== 'undefined' && userId) {
    const key = `${SLACK_CARD_SYNC_PREFIX}${userId}`
    if (sessionStorage.getItem(key) === 'ok') return
    supabase.functions
      .invoke('refresh-signup-slack-card', { body: {} })
      .then(({ error }) => {
        if (!error) sessionStorage.setItem(key, 'ok')
        else console.warn('[abmUser] refresh-signup-slack-card failed:', error.message)
      })
      .catch((err) => {
        console.warn('[abmUser] refresh-signup-slack-card failed:', err?.message || err)
      })
    return
  }
  supabase.functions.invoke('refresh-signup-slack-card', { body: {} }).catch((err) => {
    console.warn('[abmUser] refresh-signup-slack-card failed:', err?.message || err)
  })
}

/** Mark first-login setup wizard complete for the signed-in user. */
export async function markOnboardingComplete() {
  const user = await getCurrentAbmUser()
  if (!user) throw new Error('No Automatisor user for this login.')
  if (user.onboarding_complete === true) return user

  const now = new Date().toISOString()
  const { data, error } = await supabase
    .from('automatisor_user')
    .update({ onboarding_complete: true, updated_at: now })
    .eq('user_id', user.user_id)
    .select(USER_SELECT)
    .single()

  if (error) throw new Error(`Failed to save onboarding completion: ${error.message}`)
  cachedUser = data
  return data
}

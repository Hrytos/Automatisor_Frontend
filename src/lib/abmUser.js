import { supabase } from './supabaseClient.js'

let cachedUser = null
/** Deduplicate concurrent getCurrentAbmUser / first-login provision (Strict Mode, parallel page loads). */
let inflight = null

function emailLocalPart(email) {
  return String(email || '')
    .split('@')[0]
    .replace(/[._-]+/g, ' ')
    .trim()
}

function emailDomain(email) {
  const part = String(email || '').split('@')[1] || ''
  return part.trim().toLowerCase() || null
}

const USER_SELECT =
  'user_id, org_id, email, full_name, first_name, last_name, designation, user_verified, created_at'

async function findUsersByEmail(email) {
  // Prefer exact lowercase match; also catch legacy mixed-case rows via ilike.
  const { data, error } = await supabase
    .from('automatisor_user')
    .select(USER_SELECT)
    .ilike('email', email)
    .order('created_at', { ascending: true })

  if (error) throw new Error(`Failed to load automatisor_user: ${error.message}`)
  return data || []
}

/** Reuse an org for this email domain instead of inserting another "domain-as-name" stub. */
async function findOrCreateOrgForDomain(domain, companyName) {
  if (domain) {
    const { data: orgs, error } = await supabase
      .from('automatisor_org')
      .select('org_id, company_name, company_domain')
      .eq('company_domain', domain)
    if (error) throw new Error(`Failed to look up org: ${error.message}`)
    if (orgs?.length) {
      const named = orgs.find((row) => {
        const name = String(row.company_name || '').trim().toLowerCase()
        return name && name !== domain
      })
      return named || orgs[0]
    }
  }

  const { data: org, error: orgErr } = await supabase
    .from('automatisor_org')
    .insert({
      company_name: companyName,
      company_domain: domain,
    })
    .select('org_id')
    .single()
  if (orgErr) throw new Error(`Failed to create org: ${orgErr.message}`)
  return org
}

async function findExistingTeam(orgId) {
  const { data, error } = await supabase
    .from('automatisor_team')
    .select('team_id')
    .eq('org_id', orgId)
    .order('created_at', { ascending: true })
    .limit(1)
  if (error) throw new Error(`Failed to look up team: ${error.message}`)
  return data?.[0] || null
}

/**
 * First-time login: create empty org + user + default team (no portfolio data).
 * Re-checks email before insert so parallel calls don't multiply rows.
 */
async function provisionNewUser(email) {
  const existing = await findUsersByEmail(email)
  if (existing.length) return existing.find((row) => row.user_verified) || existing[0]

  const domain = emailDomain(email)
  const companyName = domain || `${emailLocalPart(email) || 'New'}'s Company`
  const displayName = emailLocalPart(email) || email

  const org = await findOrCreateOrgForDomain(domain, companyName)

  const { data: user, error: userErr } = await supabase
    .from('automatisor_user')
    .insert({
      org_id: org.org_id,
      email,
      full_name: displayName,
      first_name: displayName.split(' ')[0] || displayName,
    })
    .select(USER_SELECT)
    .single()

  // Unique race: another tab/request created the same email under this org (or we raced).
  if (userErr) {
    const again = await findUsersByEmail(email)
    if (again.length) return again[0]
    throw new Error(`Failed to create user: ${userErr.message}`)
  }

  let team = await findExistingTeam(org.org_id)
  if (!team) {
    const { data: createdTeam, error: teamErr } = await supabase
      .from('automatisor_team')
      .insert({
        org_id: org.org_id,
        name: `${companyName} Team`,
        solution: { solutions: [{ key: 1, description: '', goodFit: '', badFit: '' }] },
        note: [],
        note_comments: [],
      })
      .select('team_id')
      .single()
    if (teamErr) throw new Error(`Failed to create team: ${teamErr.message}`)
    team = createdTeam
  }

  const memberPayload = {
    team_id: team.team_id,
    user_id: user.user_id,
    org_id: org.org_id,
    role: 'admin',
  }
  let { error: memErr } = await supabase.from('automatisor_team_member').insert(memberPayload)
  if (memErr && /org_id/i.test(memErr.message)) {
    ;({ error: memErr } = await supabase.from('automatisor_team_member').insert({
      team_id: team.team_id,
      user_id: user.user_id,
      role: 'admin',
    }))
  }
  if (memErr) throw new Error(`Failed to create team membership: ${memErr.message}`)

  return user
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

  const matches = await findUsersByEmail(email)
  if (matches.length) {
    if (matches.length > 1) {
      console.warn(
        `[abmUser] ${matches.length} automatisor_user rows for ${email}; using oldest verified row. Clean up duplicates in DB.`,
      )
    }
    return matches.find((row) => row.user_verified) || matches[0]
  }

  // New login email → own empty org/team (not another user's workspace)
  return provisionNewUser(email)
}

/**
 * Current ABM person row (automatisor_user), resolved from the Supabase Auth session email.
 * Cached for the page session. Never falls back to another user's workspace.
 */
export async function getCurrentAbmUser({ refresh = false } = {}) {
  if (!refresh && cachedUser) return cachedUser
  if (inflight) return inflight

  inflight = loadCurrentAbmUser()
    .then((user) => {
      cachedUser = user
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
  return user.org_id
}

export function clearAbmUserCache() {
  cachedUser = null
  inflight = null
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

/** Mark current user as having accepted Terms, Privacy, and Cookie policies. */
export async function acceptUserPolicies() {
  const user = await getCurrentAbmUser()
  const now = new Date().toISOString()
  const { data, error } = await supabase
    .from('automatisor_user')
    .update({ user_verified: true, updated_at: now })
    .eq('user_id', user.user_id)
    .select(USER_SELECT)
    .single()

  if (error) throw new Error(`Failed to save policy acceptance: ${error.message}`)

  cachedUser = data
  return data
}

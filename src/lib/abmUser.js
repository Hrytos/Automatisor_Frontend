import { supabase } from './supabaseClient.js'

let cachedUser = null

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

/**
 * First-time login: create empty org + user + default team (no portfolio data).
 */
async function provisionNewUser(email) {
  const domain = emailDomain(email)
  const companyName = domain || `${emailLocalPart(email) || 'New'}'s Company`
  const displayName = emailLocalPart(email) || email

  const { data: org, error: orgErr } = await supabase
    .from('automatisor_org')
    .insert({
      company_name: companyName,
      company_domain: domain,
    })
    .select('org_id')
    .single()
  if (orgErr) throw new Error(`Failed to create org: ${orgErr.message}`)

  const { data: user, error: userErr } = await supabase
    .from('automatisor_user')
    .insert({
      org_id: org.org_id,
      email,
      full_name: displayName,
      first_name: displayName.split(' ')[0] || displayName,
    })
    .select('user_id, org_id, email, full_name, first_name, last_name, designation')
    .single()
  if (userErr) throw new Error(`Failed to create user: ${userErr.message}`)

  const { data: team, error: teamErr } = await supabase
    .from('automatisor_team')
    .insert({
      org_id: org.org_id,
      name: `${companyName} Team`,
      solution: null,
      note: '',
      note_comments: [],
    })
    .select('team_id')
    .single()
  if (teamErr) throw new Error(`Failed to create team: ${teamErr.message}`)

  const { error: memErr } = await supabase.from('automatisor_team_member').insert({
    team_id: team.team_id,
    user_id: user.user_id,
    org_id: org.org_id,
    role: 'admin',
  })
  if (memErr) throw new Error(`Failed to create team membership: ${memErr.message}`)

  return user
}

/**
 * Current ABM person row (automatisor_user), resolved from the Supabase Auth session email.
 * Cached for the page session. Never falls back to another user's workspace.
 */
export async function getCurrentAbmUser() {
  if (cachedUser) return cachedUser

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

  const { data, error } = await supabase
    .from('automatisor_user')
    .select('user_id, org_id, email, full_name, first_name, last_name, designation')
    .ilike('email', email)
    .maybeSingle()

  if (error) throw new Error(`Failed to load automatisor_user: ${error.message}`)

  if (data) {
    cachedUser = data
    return cachedUser
  }

  // New login email → own empty org/team (not the seeded Modex workspace)
  cachedUser = await provisionNewUser(email)
  return cachedUser
}

export async function getOrgId() {
  const user = await getCurrentAbmUser()
  return user.org_id
}

export function clearAbmUserCache() {
  cachedUser = null
}

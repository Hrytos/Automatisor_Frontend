import { supabase } from '../lib/supabaseClient.js'
import { normalizeCompanyDomain } from '../lib/companyDomain.js'
import { USER_SELECT, cacheAbmUser, findUsersByEmail } from '../lib/abmUser.js'

const DEFAULT_SOLUTION = {
  solutions: [{ key: 1, description: '', goodFit: '', badFit: '' }],
}

export async function findOrgByDomain(domain) {
  const normalized = normalizeCompanyDomain(domain)
  if (!normalized) return null

  const { data: rpcData, error: rpcError } = await supabase.rpc('find_org_by_domain', {
    p_domain: normalized,
  })
  if (!rpcError) {
    if (!rpcData || rpcData === 'null') return null
    if (typeof rpcData === 'object' && rpcData.org_id) return rpcData
  }
  if (rpcError) console.warn('[signup] find_org_by_domain RPC failed:', rpcError.message)

  const { data, error } = await supabase
    .from('automatisor_org')
    .select('org_id, company_name, company_domain')
    .eq('company_domain', normalized)
    .limit(1)
  if (error) throw new Error(`Failed to look up organization: ${error.message}`)
  return data?.[0] || null
}

async function createOrg({ companyName, domain }) {
  const { data, error } = await supabase
    .from('automatisor_org')
    .insert({
      company_name: companyName,
      company_domain: domain,
    })
    .select('org_id, company_name, company_domain')
    .single()
  if (error) throw new Error(`Failed to create organization: ${error.message}`)
  return data
}

function teamNameForUser(org, user) {
  const person =
    [user.first_name, user.last_name].filter(Boolean).join(' ').trim() ||
    String(user.full_name || '').trim() ||
    String(user.email || '').split('@')[0] ||
    'User'
  const company = String(org.company_name || '').trim() || 'Company'
  return `${company} — ${person}`
}

async function createTeamForUser(org, user) {
  const { data, error } = await supabase
    .from('automatisor_team')
    .insert({
      org_id: org.org_id,
      name: teamNameForUser(org, user),
      solution: DEFAULT_SOLUTION,
      note: [],
      note_comments: [],
    })
    .select('team_id, name')
    .single()
  if (error) throw new Error(`Failed to create team: ${error.message}`)
  return data
}

async function ensureTeamMembership(user, teamId, orgId) {
  const { data: existing, error: existingErr } = await supabase
    .from('automatisor_team_member')
    .select('user_id')
    .eq('team_id', teamId)
    .eq('user_id', user.user_id)
    .maybeSingle()
  if (existingErr) throw new Error(`Failed to check team membership: ${existingErr.message}`)
  if (existing) return

  const payload = {
    team_id: teamId,
    user_id: user.user_id,
    org_id: orgId,
    role: 'admin',
  }
  let { error } = await supabase.from('automatisor_team_member').insert(payload)
  if (error && /org_id/i.test(error.message)) {
    ;({ error } = await supabase.from('automatisor_team_member').insert({
      team_id: teamId,
      user_id: user.user_id,
      role: 'admin',
    }))
  }
  if (error) throw new Error(`Failed to assign team: ${error.message}`)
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
}) {
  const normalizedEmail = String(email || '').trim().toLowerCase()
  const domain = normalizeCompanyDomain(companyDomain)

  const { data: rpcData, error: rpcError } = await supabase.rpc('submit_signup_request', {
    p_email: normalizedEmail,
    p_first_name: String(firstName || '').trim(),
    p_last_name: String(lastName || '').trim(),
    p_company_name: String(companyName || '').trim(),
    p_company_domain: domain,
  })
  if (!rpcError && rpcData?.user_id) {
    const rows = await findUsersByEmail(normalizedEmail).catch(() => [])
    if (rows.length) cacheAbmUser(rows[0])
    return { user: rows[0] || null, org: null, joinedExistingOrg: Boolean(rpcData.joined_existing_org) }
  }
  if (rpcError) console.warn('[signup] submit_signup_request RPC failed:', rpcError.message)

  const existing = await findUsersByEmail(normalizedEmail)
  if (existing.length) {
    const user = existing[0]
    cacheAbmUser(user)
    return { user, org: null, joinedExistingOrg: true }
  }

  let org = await findOrgByDomain(domain)
  const joinedExistingOrg = !!org
  if (!org) {
    org = await createOrg({
      companyName: String(companyName || '').trim(),
      domain,
    })
  }

  const first = String(firstName || '').trim()
  const last = String(lastName || '').trim()
  const fullName = [first, last].filter(Boolean).join(' ')

  const { data: user, error } = await supabase
    .from('automatisor_user')
    .insert({
      org_id: org.org_id,
      email: normalizedEmail,
      first_name: first,
      last_name: last,
      full_name: fullName,
      user_verified: true,
      access_enabled: false,
      email_verified: false,
    })
    .select(USER_SELECT)
    .single()

  if (error) {
    const again = await findUsersByEmail(normalizedEmail)
    if (again.length) {
      cacheAbmUser(again[0])
      return { user: again[0], org, joinedExistingOrg }
    }
    throw new Error(`Failed to create user: ${error.message}`)
  }

  cacheAbmUser(user)
  return { user, org, joinedExistingOrg }
}

export async function listSignupRequests() {
  const { data, error } = await supabase
    .from('automatisor_user')
    .select(
      'user_id, org_id, email, full_name, first_name, last_name, access_enabled, email_verified, created_at',
    )
    .eq('access_enabled', false)
    .order('created_at', { ascending: false })
  if (error) throw new Error(`Failed to load signup requests: ${error.message}`)

  const orgIds = [...new Set((data || []).map((row) => row.org_id).filter(Boolean))]
  let orgs = []
  if (orgIds.length) {
    const { data: orgRows, error: orgErr } = await supabase
      .from('automatisor_org')
      .select('org_id, company_name, company_domain')
      .in('org_id', orgIds)
    if (orgErr) throw new Error(`Failed to load organizations: ${orgErr.message}`)
    orgs = orgRows || []
  }
  const orgById = new Map(orgs.map((org) => [org.org_id, org]))
  return (data || []).map((row) => ({
    ...row,
    org: orgById.get(row.org_id) || null,
  }))
}

/** Enable access and create a new team for this user. Never joins an existing team. */
export async function approveSignupRequest(userId) {
  const { data: user, error: userErr } = await supabase
    .from('automatisor_user')
    .select(USER_SELECT)
    .eq('user_id', userId)
    .single()
  if (userErr) throw new Error(`Failed to load user: ${userErr.message}`)
  if (!user.email_verified) {
    throw new Error('They need to confirm their email before you can approve this request.')
  }

  const { data: org, error: orgErr } = await supabase
    .from('automatisor_org')
    .select('org_id, company_name, company_domain')
    .eq('org_id', user.org_id)
    .single()
  if (orgErr) throw new Error(`Failed to load organization: ${orgErr.message}`)

  const created = await createTeamForUser(org, user)
  await ensureTeamMembership(user, created.team_id, org.org_id)

  const { data: updated, error: updateErr } = await supabase
    .from('automatisor_user')
    .update({ access_enabled: true, updated_at: new Date().toISOString() })
    .eq('user_id', userId)
    .select(USER_SELECT)
    .single()
  if (updateErr) throw new Error(`Failed to enable access: ${updateErr.message}`)

  try {
    const { error: mailErr } = await supabase.functions.invoke('send-approval-email', {
      body: { userId },
    })
    if (mailErr) {
      console.warn('[signup] Approval email failed:', mailErr.message)
      return { user: updated, emailWarning: mailErr.message }
    }
  } catch (err) {
    console.warn('[signup] Approval email failed:', err.message)
    return { user: updated, emailWarning: err.message }
  }
  return { user: updated }
}

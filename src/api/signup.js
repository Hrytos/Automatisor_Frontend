import { supabase } from '../lib/supabaseClient.js'
import { normalizeCompanyDomain } from '../lib/companyDomain.js'
import { USER_SELECT, cacheAbmUser, findUsersByEmail } from '../lib/abmUser.js'
import { rollbackNewTeam, seedTeamPortfolio } from '../lib/seedTeamPortfolio.js'
import catalog from '../plans/catalog.json' with { type: 'json' }

const DEFAULT_PLAN_ID = 'trial'
const TRIAL_DAYS =
  catalog.plans.find((row) => row.plan_id === DEFAULT_PLAN_ID)?.trial_days ?? 14

function defaultTrialEndsAt() {
  const ends = new Date()
  ends.setUTCDate(ends.getUTCDate() + TRIAL_DAYS)
  return ends.toISOString()
}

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

async function createTeamForUser(org, user) {
  const { data, error } = await supabase
    .from('automatisor_team')
    .insert({
      org_id: org.org_id,
      name: 'Default',
      solution: DEFAULT_SOLUTION,
      note: [],
      note_comments: [],
      plan_id: DEFAULT_PLAN_ID,
      plan_overrides: {},
      trial_ends_at: defaultTrialEndsAt(),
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
    // Live DB may still default onboarding_complete=true until migrate_onboarding_signup_fix.sql is run.
    const { error: onboardingFixErr } = await supabase.rpc('ensure_signup_onboarding_pending', {
      p_email: normalizedEmail,
    })
    if (onboardingFixErr) {
      console.warn('[signup] ensure_signup_onboarding_pending failed:', onboardingFixErr.message)
    }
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
      user_verified: false,
      access_enabled: false,
      email_verified: false,
      onboarding_complete: false,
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

export async function sendRequestReceivedEmail(email) {
  const { error } = await supabase.functions.invoke('send-request-received-email', {
    body: { email: String(email || '').trim().toLowerCase() },
  })
  if (error) throw new Error(error.message || 'Failed to send request email.')
}

export async function listSignupRequests() {
  const { data, error } = await supabase
    .from('automatisor_user')
    .select(
      'user_id, org_id, email, full_name, first_name, last_name, access_enabled, email_verified, created_at',
    )
    .order('created_at', { ascending: false })
  if (error) throw new Error(`Failed to load users: ${error.message}`)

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
  return (data || [])
    .map((row) => ({
      ...row,
      org: orgById.get(row.org_id) || null,
    }))
    .sort((a, b) => {
      if (Boolean(a.access_enabled) !== Boolean(b.access_enabled)) {
        return Number(a.access_enabled) - Number(b.access_enabled)
      }
      return new Date(b.created_at) - new Date(a.created_at)
    })
}

/** Enable access and create a new team for this user. Never joins an existing team. */
export async function approveSignupRequest(userId) {
  const { data: user, error: userErr } = await supabase
    .from('automatisor_user')
    .select(USER_SELECT)
    .eq('user_id', userId)
    .single()
  if (userErr) throw new Error(`Failed to load user: ${userErr.message}`)

  const { data: org, error: orgErr } = await supabase
    .from('automatisor_org')
    .select('org_id, company_name, company_domain')
    .eq('org_id', user.org_id)
    .single()
  if (orgErr) throw new Error(`Failed to load organization: ${orgErr.message}`)

  const created = await createTeamForUser(org, user)
  await ensureTeamMembership(user, created.team_id, org.org_id)

  try {
    await seedTeamPortfolio(created.team_id)
  } catch (err) {
    await rollbackNewTeam(created.team_id, user.user_id).catch((rollbackErr) => {
      console.warn('[signup] Failed to roll back team after seed error:', rollbackErr.message)
    })
    throw new Error(err.message || 'Failed to seed the default portfolio.')
  }

  const { data: updated, error: updateErr } = await supabase
    .from('automatisor_user')
    .update({
      access_enabled: true,
      onboarding_complete: false,
      updated_at: new Date().toISOString(),
    })
    .eq('user_id', userId)
    .select(USER_SELECT)
    .single()
  if (updateErr) throw new Error(`Failed to enable access: ${updateErr.message}`)

  try {
    await sendApprovalEmail(userId)
  } catch (err) {
    console.warn('[signup] Approval email failed:', err.message)
    return { user: updated, emailWarning: err.message }
  }
  return { user: updated }
}

export async function sendApprovalEmail(userId) {
  const { data, error } = await supabase.functions.invoke('send-approval-email', {
    body: {
      userId,
      redirectTo: typeof window !== 'undefined' ? `${window.location.origin}/?setPassword=1` : undefined,
    },
  })
  const detail = data?.error || (await readFunctionError(error))
  if (error || data?.error) {
    throw new Error(detail || error?.message || 'Failed to send approval email.')
  }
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

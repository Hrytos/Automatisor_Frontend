import { supabase } from '../lib/supabaseClient.js'
import { normalizeCompanyDomain } from '../lib/companyDomain.js'
import { USER_SELECT, cacheAbmUser, findUsersByEmail } from '../lib/abmUser.js'
import { readInviteTokenForSession, readTeamInviteToken } from '../lib/teamInvite.js'
import { invokeAuthedFunction } from '../lib/invokeAuthedFunction.js'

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
}) {
  const normalizedEmail = String(email || '').trim().toLowerCase()
  const domain = normalizeCompanyDomain(companyDomain)
  const token =
    String(inviteToken || readInviteTokenForSession(normalizedEmail) || readTeamInviteToken() || '').trim() ||
    null

  const { data: rpcData, error: rpcError } = await supabase.rpc('submit_signup_request', {
    p_email: normalizedEmail,
    p_first_name: String(firstName || '').trim(),
    p_last_name: String(lastName || '').trim(),
    p_company_name: String(companyName || '').trim(),
    p_company_domain: domain,
    p_invite_token: token,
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
      user_verified: false,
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

export async function sendRequestReceivedEmail(email) {
  const { data, error } = await supabase.functions.invoke('send-request-received-email', {
    body: {
      email: String(email || '').trim().toLowerCase(),
    },
  })
  const detail = data?.error || (await readFunctionError(error))
  if (error || data?.error) {
    throw new Error(detail || error?.message || 'Failed to send confirmation email.')
  }
}

/** After email confirm — create team + seed portfolio (idempotent). Requires JWT. */
export async function provisionSignupTeam({ inviteToken } = {}) {
  const token = String(inviteToken || readTeamInviteToken() || '').trim()
  const body = token ? { inviteToken: token } : {}
  // Sends the current session token explicitly and, on a 401, refreshes it and tries once more.
  // A plain invoke sent a stale token right after sign-in or a long idle tab.
  try {
    return await invokeAuthedFunction('provision-signup-team', body)
  } catch (err) {
    throw new Error(err?.message || 'Failed to set up your workspace.')
  }
}

function sortSignupRequestRows(rows) {
  return [...rows].sort((a, b) => {
    if (Boolean(a.access_enabled) !== Boolean(b.access_enabled)) {
      return Number(a.access_enabled) - Number(b.access_enabled)
    }
    return new Date(b.created_at) - new Date(a.created_at)
  })
}

/** PostgREST returns jsonb from list_users_for_super_admin as a parsed array (or occasionally a string). */
function parseSuperAdminUsersRpc(data) {
  if (Array.isArray(data)) return data
  if (typeof data === 'string') {
    try {
      const parsed = JSON.parse(data)
      if (Array.isArray(parsed)) return parsed
    } catch {
      return null
    }
  }
  return null
}

function shouldFallbackFromSuperAdminUsersRpc(rpcError) {
  if (!rpcError?.message) return true
  return /Could not find the function|schema cache|Forbidden|PGRST202/i.test(rpcError.message)
}

export async function listSignupRequests() {
  const { data: rpcRows, error: rpcError } = await supabase.rpc('list_users_for_super_admin')
  const parsed = !rpcError ? parseSuperAdminUsersRpc(rpcRows) : null
  if (parsed) {
    return sortSignupRequestRows(parsed)
  }
  if (rpcError && !shouldFallbackFromSuperAdminUsersRpc(rpcError)) {
    throw new Error(`Failed to load users: ${rpcError.message}`)
  }
  if (rpcError) {
    console.warn(
      '[signup] list_users_for_super_admin unavailable; using limited fallback. Run scripts/migrate_super_admin_list_users.sql in Supabase.',
      rpcError.message,
    )
  }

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
  return sortSignupRequestRows(
    (data || []).map((row) => ({
      ...row,
      org: orgById.get(row.org_id) || null,
    })),
  )
}

/** Enable access and create a new team for this user. Never joins an existing team. */
export async function approveSignupRequest(userId) {
  const { data, error } = await supabase.functions.invoke('approve-signup-request', {
    body: {
      userId,
      redirectTo: typeof window !== 'undefined' ? `${window.location.origin}/` : undefined,
    },
  })
  const detail = data?.error || (await readFunctionError(error))
  if (error || data?.error) {
    throw new Error(detail || error?.message || 'Failed to approve signup.')
  }
  const user = data?.user
  if (user) cacheAbmUser(user)
  if (data?.emailWarning) {
    return { user, emailWarning: data.emailWarning, alreadyApproved: Boolean(data.alreadyApproved) }
  }
  return { user, alreadyApproved: Boolean(data.alreadyApproved) }
}

export async function sendApprovalEmail(userId) {
  const { data, error } = await supabase.functions.invoke('send-approval-email', {
    body: {
      userId,
      redirectTo: typeof window !== 'undefined' ? `${window.location.origin}/` : undefined,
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

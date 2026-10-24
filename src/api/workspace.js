import { supabase } from '../lib/supabaseClient.js'
import { getCurrentAbmUser } from '../lib/abmUser.js'
import { getTeamId } from '../lib/teamId.js'
import { getSelectedWorkspace } from '../lib/workspaceContext.js'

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

/** Super-admin org picker: find/create org + Default team (trial), seed portfolio when new team. */
export async function provisionOrgTeamForSuperAdmin({
  companyDomain,
  companyName = '',
  teamName = 'Default',
}) {
  const { data, error } = await supabase.functions.invoke('super-admin-provision-team', {
    body: {
      companyDomain: String(companyDomain || '').trim(),
      companyName: String(companyName || '').trim(),
      teamName: String(teamName || 'Default').trim() || 'Default',
    },
  })
  const detail = data?.error || (await readFunctionError(error))
  if (error || data?.error) {
    throw new Error(detail || error?.message || 'Failed to provision workspace.')
  }
  return data
}

export async function listOrgsForSuperAdmin() {
  const { data, error } = await supabase
    .from('automatisor_org')
    .select('org_id, company_name, company_domain')
    .order('company_name', { ascending: true })
  if (error) throw error
  return data || []
}

function personLabel(user) {
  const full = String(user?.full_name || '').trim()
  if (full) return full
  const parts = [user?.first_name, user?.last_name].map((part) => String(part || '').trim()).filter(Boolean)
  if (parts.length) return parts.join(' ')
  return String(user?.email || '').trim()
}

/** Teams for one org, with the earliest member as the person who created the team. */
export async function listTeamsForOrg(orgId) {
  const { data: rpcRows, error: rpcError } = await supabase.rpc('list_org_teams_with_creators', {
    p_org_id: orgId,
  })
  if (!rpcError && Array.isArray(rpcRows)) {
    return rpcRows.map((row) => ({
      team_id: row.team_id,
      name: row.name,
      created_by: row.created_by || null,
      members: Array.isArray(row.members) ? row.members.filter(Boolean) : [],
    }))
  }
  if (rpcError && !/Could not find the function|schema cache/i.test(rpcError.message)) {
    throw rpcError
  }

  const { data: teams, error } = await supabase
    .from('automatisor_team')
    .select('team_id, name, created_at')
    .eq('org_id', orgId)
    .order('created_at', { ascending: true })
  if (error) throw error
  if (!teams?.length) return []

  const teamIds = teams.map((team) => team.team_id)
  const { data: members, error: memberError } = await supabase
    .from('automatisor_team_member')
    .select('team_id, user_id, created_at')
    .in('team_id', teamIds)
    .order('created_at', { ascending: true })
  if (memberError) throw memberError

  const earliestByTeam = new Map()
  for (const member of members || []) {
    if (!earliestByTeam.has(member.team_id)) earliestByTeam.set(member.team_id, member)
  }

  const userIds = [
    ...new Set((members || []).map((member) => member.user_id).filter(Boolean)),
  ]
  const usersById = new Map()
  if (userIds.length) {
    const { data: users, error: userError } = await supabase
      .from('automatisor_user')
      .select('user_id, full_name, first_name, last_name, email')
      .in('user_id', userIds)
    if (userError) throw userError
    for (const user of users || []) usersById.set(user.user_id, user)
  }

  const membersByTeam = new Map()
  for (const member of members || []) {
    const list = membersByTeam.get(member.team_id) || []
    const label = personLabel(usersById.get(member.user_id))
    if (label) list.push(label)
    membersByTeam.set(member.team_id, list)
  }

  return teams.map((team) => {
    const member = earliestByTeam.get(team.team_id)
    const createdBy = personLabel(member ? usersById.get(member.user_id) : null)
    return {
      team_id: team.team_id,
      name: team.name,
      created_by: createdBy || null,
      members: membersByTeam.get(team.team_id) || [],
    }
  })
}

const SELLER_FALLBACK = 'Your company'

async function loadOrgCompanyName(orgId) {
  const id = String(orgId || '').trim()
  if (!id) return ''
  const { data, error } = await supabase
    .from('automatisor_org')
    .select('company_name')
    .eq('org_id', id)
    .maybeSingle()
  if (error) throw new Error(`Failed to load organization: ${error.message}`)
  return String(data?.company_name || '').trim()
}

/**
 * Seller display name for campaigns and messaging — org behind the active team,
 * not solution product names.
 */
export async function getOrgCompanyNameForActiveTeam() {
  const teamId = await getTeamId()
  const { data: teamRow, error: teamErr } = await supabase
    .from('automatisor_team')
    .select('org_id')
    .eq('team_id', teamId)
    .maybeSingle()
  if (teamErr) throw new Error(`Failed to load team: ${teamErr.message}`)

  const fromTeamOrg = await loadOrgCompanyName(teamRow?.org_id)
  if (fromTeamOrg) return fromTeamOrg

  const workspace = getSelectedWorkspace()
  const fromWorkspace = String(workspace?.orgName || '').trim()
  if (fromWorkspace) return fromWorkspace

  const user = await getCurrentAbmUser()
  const fromUserOrg = await loadOrgCompanyName(user?.org_id)
  if (fromUserOrg) return fromUserOrg

  return SELLER_FALLBACK
}

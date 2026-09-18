import { supabase } from '../lib/supabaseClient.js'
import { getCurrentAbmUser } from '../lib/abmUser.js'
import { getTeamId } from '../lib/teamId.js'
import { getSelectedWorkspace } from '../lib/workspaceContext.js'

export async function listOrgsForSuperAdmin() {
  const { data, error } = await supabase
    .from('automatisor_org')
    .select('org_id, company_name, company_domain')
    .order('company_name', { ascending: true })
  if (error) throw error
  return data || []
}

/** Prefer a team named Sales; otherwise the org's first team. */
export async function resolveDefaultTeamForOrg(orgId) {
  const { data, error } = await supabase
    .from('automatisor_team')
    .select('team_id, name')
    .eq('org_id', orgId)
    .order('created_at', { ascending: true })
  if (error) throw error
  if (!data?.length) {
    throw new Error('No team found for this organization.')
  }
  return data.find((row) => row.name === 'Sales') || data[0]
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

import { supabase } from '../lib/supabaseClient.js'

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

import { supabase } from '../lib/supabaseClient.js'
import { getCurrentAbmUser } from '../lib/abmUser.js'
import { getTeamId } from '../lib/teamId.js'

/**
 * Vendor domain for onboarding research — same as org company_domain from signup.
 */
export async function getOnboardingVendorDomain() {
  const teamId = await getTeamId()
  const { data: teamRow, error: teamErr } = await supabase
    .from('automatisor_team')
    .select('org_id')
    .eq('team_id', teamId)
    .maybeSingle()
  if (teamErr) throw new Error(`Failed to load team: ${teamErr.message}`)
  const orgId = teamRow?.org_id
  if (!orgId) throw new Error('No organization for the active team.')

  const { data, error } = await supabase
    .from('automatisor_org')
    .select('company_domain, company_name')
    .eq('org_id', orgId)
    .maybeSingle()

  if (error) throw new Error(`Failed to load organization: ${error.message}`)
  const domain = String(data?.company_domain || '').trim()
  if (!domain) throw new Error('Organization has no company domain.')
  return { domain, companyName: data?.company_name || '' }
}

/** Session context passed into onboarding services (research → ICP → Qualify). */
export async function getOnboardingContext() {
  const user = await getCurrentAbmUser()
  if (!user) throw new Error('Not signed in.')
  const teamId = await getTeamId()
  const { domain, companyName } = await getOnboardingVendorDomain()
  return {
    userId: user.user_id,
    orgId: user.org_id,
    teamId,
    vendorDomain: domain,
    companyName,
    firstName: user.first_name || user.full_name?.split(' ')[0] || '',
  }
}

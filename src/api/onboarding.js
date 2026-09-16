import { supabase } from '../lib/supabaseClient.js'
import { getCurrentAbmUser } from '../lib/abmUser.js'
import { getTeamId } from '../lib/teamId.js'

/**
 * Vendor domain for onboarding research — same as org company_domain from signup.
 */
export async function getOnboardingVendorDomain() {
  const user = await getCurrentAbmUser()
  if (!user?.org_id) throw new Error('No organization for this user.')

  const { data, error } = await supabase
    .from('automatisor_org')
    .select('company_domain, company_name')
    .eq('org_id', user.org_id)
    .maybeSingle()

  if (error) throw new Error(`Failed to load organization: ${error.message}`)
  const domain = String(data?.company_domain || '').trim()
  if (!domain) throw new Error('Organization has no company domain.')
  return { domain, companyName: data?.company_name || '' }
}

/** Session context passed into onboarding services (research → ICP → Discover). */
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

import { apiPost } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'

/**
 * Vendor domain for onboarding research — same as org company_domain from signup.
 */
export async function getOnboardingVendorDomain() {
  const teamId = await getTeamId()
  return apiPost('/onboarding/get-onboarding-vendor-domain', { teamId })
}

/** Session context passed into onboarding services (research → ICP → Qualify). */
export async function getOnboardingContext() {
  const teamId = await getTeamId()
  return apiPost('/onboarding/get-onboarding-context', { teamId })
}

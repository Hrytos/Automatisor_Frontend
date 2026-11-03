import { apiJob } from '../../lib/apiClient.js'

/** Onboarding step 1 — vendor research with web search (backend/app/domain/onboarding.py). */
export async function researchVendor(domain, companyName, { onProgress } = {}) {
  return apiJob('/onboarding/research-vendor', { domain, companyName: companyName || '' }, { onProgress })
}

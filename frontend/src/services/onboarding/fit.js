import { apiJob } from '../../lib/apiClient.js'

/** Onboarding step 2 — fit profile for one offering (backend/app/domain/onboarding.py). */
export async function buildFitProfile({ domain, vendor, offering, siblings = [] }, { onProgress } = {}) {
  return apiJob('/onboarding/build-fit-profile', { domain, vendor, offering, siblings }, { onProgress })
}

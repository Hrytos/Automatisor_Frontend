import { apiJob } from '../../lib/apiClient.js'

/** Onboarding step 3 — ideal facility profile recommendations (backend/app/domain/onboarding.py). */
export async function recommendIcpFromProfile(fitProfile, { onProgress } = {}) {
  return apiJob('/onboarding/recommend-icp-from-profile', { fitProfile }, { onProgress })
}

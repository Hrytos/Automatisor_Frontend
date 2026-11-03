/**
 * Onboarding steps 1–2 call OpenAI from the backend (backend/app/domain/onboarding.py),
 * so they are available whenever the app can reach the API.
 */
export function isOnboardingResearchApiAvailable() {
  return true
}

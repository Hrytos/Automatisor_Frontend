/**
 * Onboarding steps 1–2 run in the browser (src/services/onboarding/).
 * They call OpenAI via createResponse — direct key in dev, Lambda proxy in prod.
 */

function proxyMode() {
  const mode = String(import.meta.env.VITE_OPENAI_PROXY || '').trim().toLowerCase()
  if (mode === 'direct') return 'direct'
  if (mode === 'lambda') return 'lambda'
  if (import.meta.env.PROD) return 'lambda'
  return 'direct'
}

/** True when steps 1–2 can call the Responses API (direct key or Lambda). */
export function isOnboardingResearchApiAvailable() {
  if (proxyMode() === 'lambda') {
    return Boolean(String(import.meta.env.VITE_OPENAI_LAMBDA_URL || '').trim())
  }
  return Boolean(import.meta.env.VITE_OPENAI_API_KEY)
}

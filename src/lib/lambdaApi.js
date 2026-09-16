/**
 * Lambda Function URL — thin OpenAI proxy only:
 *   POST /openai/chat       → chat/completions
 *   POST /openai/responses  → responses (web_search for onboarding steps 1–2)
 *
 * Prompts and onboarding logic live in src/services/onboarding/.
 * Set VITE_OPENAI_LAMBDA_URL to the Function URL + /openai/chat.
 */
export function getLambdaBaseUrl() {
  const raw = String(import.meta.env.VITE_OPENAI_LAMBDA_URL || '').trim().replace(/\/$/, '')
  if (!raw) return null
  if (raw.endsWith('/openai/chat')) return raw.slice(0, -'/openai/chat'.length)
  if (raw.endsWith('/openai/responses')) return raw.slice(0, -'/openai/responses'.length)
  return raw
}

export function getLambdaChatUrl() {
  const raw = String(import.meta.env.VITE_OPENAI_LAMBDA_URL || '').trim().replace(/\/$/, '')
  if (!raw) return null
  if (raw.endsWith('/openai/chat')) return raw
  return `${getLambdaBaseUrl()}/openai/chat`
}

export function getLambdaResponsesUrl() {
  const base = getLambdaBaseUrl()
  return base ? `${base}/openai/responses` : null
}

export function isLambdaConfigured() {
  return Boolean(getLambdaBaseUrl())
}

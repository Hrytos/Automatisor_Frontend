const DEFAULT_PAUSE_MS = 60_000
const CREDITS_EXHAUSTED_PAUSE_MS = 24 * 60 * 60 * 1000

let pausedUntil = 0
let creditsExhausted = false

export function isOpenAiCreditsExhausted() {
  return creditsExhausted
}

export function markOpenAiCreditsExhausted() {
  creditsExhausted = true
  pausedUntil = Date.now() + CREDITS_EXHAUSTED_PAUSE_MS
}

export function markOpenAiRateLimited(pauseMs = DEFAULT_PAUSE_MS) {
  if (creditsExhausted) return
  pausedUntil = Math.max(pausedUntil, Date.now() + pauseMs)
}

export function noteOpenAiError(err) {
  const status = err?.status
  const code = String(err?.code || '')
  const message = String(err?.message || '')
  const quotaExhausted =
    status === 402 ||
    code === 'insufficient_quota' ||
    /insufficient_quota|exceeded your current quota|billing hard limit|credit balance is too low|out of credits|quota exceeded/i.test(
      message,
    )
  if (quotaExhausted) {
    markOpenAiCreditsExhausted()
    return true
  }
  if (status === 429) {
    markOpenAiRateLimited()
    return true
  }
  return false
}

export function getOpenAiPausedMs() {
  return Math.max(0, pausedUntil - Date.now())
}

export function isOpenAiPaused() {
  return creditsExhausted || getOpenAiPausedMs() > 0
}

export async function waitForOpenAiIfPaused() {
  if (creditsExhausted) return
  const ms = getOpenAiPausedMs()
  if (ms <= 0) return
  await new Promise((resolve) => setTimeout(resolve, ms))
}
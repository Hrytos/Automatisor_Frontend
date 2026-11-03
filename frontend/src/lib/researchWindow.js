export const RESEARCH_WINDOW_MS = 24 * 60 * 60 * 1000

/** Share of the 24-hour window still left, from 1 (just added) to 0 (elapsed). */
export function researchWindowRemaining(startedAt, now = Date.now()) {
  if (!startedAt) return 1
  const start = new Date(startedAt).getTime()
  if (!Number.isFinite(start)) return 1
  const elapsed = Math.max(0, now - start)
  return Math.min(1, Math.max(0, 1 - elapsed / RESEARCH_WINDOW_MS))
}

/** Remaining time in the 24-hour window, rounded up to the next minute. */
export function formatResearchWindowLeft(startedAt, now = Date.now()) {
  const start = startedAt ? new Date(startedAt).getTime() : now
  const startMs = Number.isFinite(start) ? start : now
  const msLeft = Math.max(0, RESEARCH_WINDOW_MS - Math.max(0, now - startMs))
  const totalMinutes = msLeft <= 0 ? 0 : Math.ceil(msLeft / 60000 - 1e-9)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`
  return `${minutes}m`
}

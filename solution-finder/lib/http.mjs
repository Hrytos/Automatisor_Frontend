/**
 * Polite fetching for vendor marketing sites.
 *
 * Vendor sites are third-party and unpredictable: some redirect, some rate-limit,
 * some are slow. Every fetch here is bounded by a timeout and never throws — callers
 * get `{ ok, status, text, url, error }` so one bad page cannot abort a whole crawl.
 */

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

const DEFAULT_TIMEOUT_MS = 20000

export async function fetchText(url, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml,application/xml' },
    })
    if (!res.ok) {
      return { ok: false, status: res.status, text: '', url, error: `HTTP ${res.status}` }
    }
    return { ok: true, status: res.status, text: await res.text(), url: res.url || url, error: null }
  } catch (err) {
    const reason = err?.name === 'AbortError' ? `timed out after ${timeoutMs}ms` : err.message
    return { ok: false, status: 0, text: '', url, error: reason }
  } finally {
    clearTimeout(timer)
  }
}

/** Normalize whatever the user gave us ("vecnarobotics.com", "https://www.x.com/") into an origin. */
export function toOrigin(input) {
  const raw = String(input || '').trim()
  if (!raw) return null
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
  try {
    return new URL(withScheme).origin
  } catch {
    return null
  }
}

export function hostOf(input) {
  const origin = toOrigin(input)
  return origin ? new URL(origin).host.replace(/^www\./, '') : String(input || '').trim()
}

/** Absolute, same-origin, fragment-free URL — or null if it doesn't qualify. */
export function resolveSameOrigin(href, baseUrl) {
  if (!href) return null
  const raw = String(href).trim()
  if (!raw || raw.startsWith('#') || /^(mailto|tel|javascript):/i.test(raw)) return null
  try {
    const url = new URL(raw, baseUrl)
    if (!/^https?:$/.test(url.protocol)) return null
    if (new URL(baseUrl).host !== url.host) return null
    url.hash = ''
    return url.toString()
  } catch {
    return null
  }
}

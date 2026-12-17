/**
 * Sites from `account_sites` for the Discover map, and saving check results on them.
 * The reads, writes and shaping run in the backend (/discovery-map/*).
 *
 * Which sites: every site with a Google Maps link and a US position. A site's check is
 * `null` when there is no stored evidence or it is 90+ days old (then the card checks again).
 */
import { apiPost } from '../lib/apiClient.js'

/** A stored check older than this is checked again when the site is clicked. */
export const EVIDENCE_MAX_AGE_DAYS = 90

export function parseSiteMetadata(raw) {
  let value = raw
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return {}
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

// Kept for the browser session so coming back to Discover is instant.
// Site objects are updated in place (check results), so the copy stays current.
const CACHE_MS = 10 * 60 * 1000
let cached = null

export function loadDiscoveryMapSites({ fresh = false } = {}) {
  if (!fresh && cached && Date.now() - cached.at < CACHE_MS) return cached.promise
  const promise = apiPost('/discovery-map/sites', { fresh }).then((data) => ({
    sites: data?.sites || [],
    linked: data?.linked || 0,
  }))
  cached = { at: Date.now(), promise }
  promise.catch(() => {
    if (cached?.promise === promise) cached = null
  })
  return promise
}

/**
 * Store a check on the site, only when it passed (a warehouse). Any other result is noted
 * in metadata.last_check; a new "not a warehouse" removes old evidence. A failed check changes nothing.
 */
/** A check's reason as saved: whole, up to `max` characters, ending at a full sentence when longer. */
export function wholeSentences(value, max = 1500) {
  const text = String(value || '').trim()
  if (text.length <= max) return text
  const clipped = text.slice(0, max)
  const end = Math.max(clipped.lastIndexOf('. '), clipped.lastIndexOf('! '), clipped.lastIndexOf('? '))
  return end > 0 ? clipped.slice(0, end + 1) : clipped
}

/**
 * A saved reason for the card. Older checks were saved cut at 300 characters, mid-word:
 * keep all of it, end at the last whole word, and add "…" so it reads as shortened.
 */
/**
 * The text without its sources: the card does not show them. Drops markdown links that are only
 * a source ("([site.com](https://…))", cut off or not), bare web addresses and "(site.com)";
 * a markdown link with words keeps its words.
 */
export function withoutSourceLinks(value) {
  return String(value || '')
    .replace(/\s*\(\s*\[[^\]]*\]\([^)]*\)?\s*\)?/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)?/g, (_, label) => (/^(https?:\/\/|www\.)|^[\w-]+(\.[\w-]+)+$/i.test(label.trim()) ? '' : label))
    .replace(/\s*\(?\b(https?:\/\/|www\.)\S*/gi, '')
    .replace(/\s*\((www\.)?[\w-]+(\.[\w-]+)*\.(com|org|net|io|gov|edu|co|us|biz|info)(\/[^)\s]*)?\)/gi, '')
    .replace(/\s+([.,;:])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

export function readableReason(value) {
  const text = String(value || '').trim()
  if (!text || /[.!?)"”]$/.test(text)) return text
  const cut = text.lastIndexOf(' ')
  return `${(cut > 0 ? text.slice(0, cut) : text).replace(/[,;:\s]+$/, '')}…`
}

export async function saveSiteCheck(siteId, check) {
  if (!check || check.failed) return
  await apiPost('/discovery-map/save-site-check', { siteId, check })
}

/** After a Google place is saved as a site: store its map position (if none yet) and its check. */
export async function storeMapDetails(siteId, { lat, lng, check } = {}) {
  return apiPost('/discovery-map/store-map-details', { siteId, lat, lng, check: check || null })
}

/**
 * A Google place that passed the warehouse check becomes one of our sites (account by domain,
 * site reused or created). Nothing is added to the team: that is what the heart does.
 * Returns the site in the map's shape, or null when there is no company domain.
 */
export async function addDiscoveredSite(place, check) {
  return apiPost('/discovery-map/add-discovered-site', { place, check })
}

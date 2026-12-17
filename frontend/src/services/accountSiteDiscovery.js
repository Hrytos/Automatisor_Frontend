/**
 * Add account: what runs before the Discover map opens.
 *
 *   1. checkDomainReachable    the domain exists (it has a DNS address record). The lookup
 *                              uses Cloudflare's free public DNS service (no key, no cost).
 *   2. siteDiscoveryFreshness  the account's sites, and accounts.sites_searched_at: the date of
 *                              its last site search (markAccountSitesSearched). With sites and a
 *                              search within SITE_DISCOVERY_MAX_AGE_DAYS days, the sites are shown
 *                              as they are; otherwise the site search runs (start-company-discovery).
 *                              Not accounts.updated_at: other updates change that date too.
 *   3. watchAccountSites       while the search runs, reads the account's sites every few
 *                              seconds, places them on the map, and starts the warehouse check
 *                              (the micro research) on each one that needs it (needsSiteCheck).
 *                              finish() waits for every check, so Discover opens with the
 *                              warehouse sites already decided.
 *
 * VITE_SITE_DISCOVERY_MAX_AGE_DAYS sets the number of days (default 90).
 */

import { apiPost } from '../lib/apiClient.js'
import { prepareAccountMapSites } from '../api/companyDiscovery.js'
import { needsSiteCheck, queueSiteCheck } from './discovery/siteCheckQueue.js'

const DAY_MS = 24 * 60 * 60 * 1000

export const SITE_DISCOVERY_MAX_AGE_DAYS = (() => {
  const days = Number(import.meta.env.VITE_SITE_DISCOVERY_MAX_AGE_DAYS)
  return Number.isFinite(days) && days >= 0 ? days : 90
})()

async function hasAddress(name) {
  for (const type of ['A', 'AAAA', 'CNAME']) {
    const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}`, {
      headers: { Accept: 'application/dns-json' },
    })
    if (!res.ok) throw new Error(`DNS lookup failed (${res.status})`)
    const payload = await res.json()
    if (payload.Status === 3) return false // NXDOMAIN: the name does not exist
    if ((payload.Answer || []).length) return true
  }
  return false
}

/**
 * Does the domain lead somewhere? True when it (or its www. name) has a DNS address.
 * Returns `{ ok, checked }`. When the lookup itself fails, `ok` is true and `checked`
 * false: our own network problem must not block adding an account.
 */
export async function checkDomainReachable(domain) {
  const bare = String(domain || '')
    .trim()
    .toLowerCase()
    .replace(/^www\./, '')
  if (!bare) return { ok: false, checked: true }
  try {
    if (await hasAddress(bare)) return { ok: true, checked: true }
    return { ok: await hasAddress(`www.${bare}`), checked: true }
  } catch (err) {
    console.warn('[accounts] domain check failed', err)
    return { ok: true, checked: false }
  }
}

/**
 * `{ siteCount, searchedAt, fresh }` for an account.
 * searchedAt: accounts.sites_searched_at, the date of the last site search (empty: never).
 * fresh: it has sites, and the last search was within SITE_DISCOVERY_MAX_AGE_DAYS days.
 * Throws when the date cannot be read (the caller then runs the search).
 */
export async function siteDiscoveryFreshness(accountId) {
  const state = await apiPost('/account-checks/site-discovery-state', { accountId })
  const siteCount = state?.siteCount || 0
  const searchedAt = state?.searchedAt || null
  const age = searchedAt ? Date.now() - new Date(searchedAt).getTime() : Infinity
  return { siteCount, searchedAt, fresh: siteCount > 0 && age <= SITE_DISCOVERY_MAX_AGE_DAYS * DAY_MS }
}

/** The site search ran: set accounts.sites_searched_at to now. */
export async function markAccountSitesSearched(accountId) {
  await apiPost('/account-checks/mark-sites-searched', { accountId })
}

/**
 * Watch the account's sites: place each one on the map (Google lookup when it has no
 * position yet) and check each one that needs it, in the background.
 * onProgress({ found, checking, checked, warehouses }) after every read and every check.
 *   found       the account's sites
 *   checking    checks started
 *   checked     checks finished
 *   warehouses  sites with warehouse evidence (stored before, or from a check now)
 * Returns { finish }: finish() stops reading after one last read (sites saved at the very
 * end), waits for every check, and returns the final counts.
 * With `intervalMs: 0` it reads once: for an account whose sites need no new search.
 */
export function watchAccountSites(accountId, { onProgress, intervalMs = 4000 } = {}) {
  const started = new Map()
  const warehouses = new Set()
  let found = 0
  let checked = 0
  let stopped = false
  let timer = 0
  let reading = null

  const counts = () => ({ found, checking: started.size, checked, warehouses: warehouses.size })
  const report = () => onProgress?.(counts())

  const read = async () => {
    const { sites, unplaced } = await prepareAccountMapSites(accountId)
    found = sites.length + unplaced
    for (const site of sites) {
      if (site.hasEvidence) warehouses.add(site.siteId)
      if (started.has(site.siteId) || !needsSiteCheck(site)) continue
      started.set(
        site.siteId,
        queueSiteCheck(site).then((result) => {
          checked += 1
          if (result?.status === 'warehouse') warehouses.add(site.siteId)
          report()
        }),
      )
    }
    report()
  }
  const readOnce = () => {
    reading = (reading || Promise.resolve()).then(() => read().catch((err) => console.warn('[accounts] sites', err)))
    return reading
  }

  const loop = async () => {
    if (stopped) return
    await readOnce()
    if (!stopped && intervalMs) timer = window.setTimeout(loop, intervalMs)
  }
  if (intervalMs) loop()

  return {
    finish: async () => {
      stopped = true
      window.clearTimeout(timer)
      await readOnce()
      await Promise.all(started.values())
      return counts()
    },
  }
}

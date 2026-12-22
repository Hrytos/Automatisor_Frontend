/**
 * Site work for added accounts, shared by Add account (one account) and the CSV upload.
 *
 *   findAccountSites(accountId)   the site search (start-company-discovery), unless the account
 *                                 has sites and was searched within SITE_DISCOVERY_MAX_AGE_DAYS
 *                                 days (accounts.sites_searched_at). At most
 *                                 SEARCH_LIMIT searches run at once, and one per account.
 *   checkAccountSites(accountId)  the warehouse check on each site that needs it (one shared
 *                                 queue, see siteCheckQueue.js).
 *   checkSitesInBackground        checkAccountSites without waiting, for an account with sites.
 *   runAccountBatch               a CSV: the site search for every account; each account's
 *                                 warehouse checks start as soon as its own search is done.
 *                                 onUpdate(accountId, { state, siteCount }) reports each
 *                                 account: queued → searching → found | none | already (sites
 *                                 searched within the day limit) | failed.
 *
 * Everything runs in this browser tab. Closing the tab stops it; when an account is opened
 * on Discover, the sites still without a check are checked then.
 */

import { startCompanyDiscovery } from '../api/companyDiscovery.js'
import { markAccountSitesSearched, siteDiscoveryFreshness, watchAccountSites } from './accountSiteDiscovery.js'
import { checkWarehousingCompany, isWarehousingUsable } from './warehousingCompany.js'

const SEARCH_LIMIT = 2

let searching = 0
const waiting = []
const searches = new Map()
const checks = new Map()

function inSearchSlot(run) {
  return new Promise((resolve, reject) => {
    const start = () => {
      searching += 1
      run()
        .then(resolve, reject)
        .finally(() => {
          searching -= 1
          waiting.shift()?.()
        })
    }
    if (searching < SEARCH_LIMIT) start()
    else waiting.push(start)
  })
}

/**
 * `{ searched, siteCount }`. Throws when the search fails.
 * onState('queued' | 'searching'): before the search waits for a slot, and when it starts.
 */
export function findAccountSites(accountId, { onState } = {}) {
  const id = String(accountId)
  if (searches.has(id)) return searches.get(id)
  const job = (async () => {
    const freshness = await siteDiscoveryFreshness(id).catch(() => ({ fresh: false, siteCount: 0 }))
    if (freshness.fresh) return { searched: false, siteCount: freshness.siteCount }
    const wh = await checkWarehousingCompany('', '', { accountId: id })
    if (!isWarehousingUsable(wh.warehousingCompany)) {
      return { searched: false, siteCount: freshness.siteCount || 0 }
    }
    onState?.('queued')
    const result = await inSearchSlot(() => {
      onState?.('searching')
      return startCompanyDiscovery(id)
    })
    if (result?.skipped === 'not_warehousing_company') {
      return { searched: false, siteCount: freshness.siteCount || 0 }
    }
    await markAccountSitesSearched(id).catch((err) => console.warn('[accounts] could not store the search date', err))
    const after = await siteDiscoveryFreshness(id).catch(() => null)
    return { searched: true, siteCount: Math.max(after?.siteCount || 0, result?.siteCount || 0) }
  })().finally(() => searches.delete(id))
  searches.set(id, job)
  return job
}

/**
 * Check every site of the account that needs it. Resolves when all checks are saved.
 * onProgress: as in watchAccountSites (only for the call that starts the checks).
 */
export function checkAccountSites(accountId, { onProgress } = {}) {
  const id = String(accountId)
  if (checks.has(id)) return checks.get(id)
  const job = watchAccountSites(id, { intervalMs: 0, onProgress })
    .finish()
    .finally(() => checks.delete(id))
  checks.set(id, job)
  return job
}

/** Start the account's warehouse checks without waiting for them. */
export function checkSitesInBackground(accountId, { onProgress } = {}) {
  checkAccountSites(accountId, { onProgress }).catch((err) => console.warn('[accounts] site checks', accountId, err))
}

/** A CSV: find the sites of every account, then check them. accounts: [{ id }]. */
export async function runAccountBatch(accounts, { onUpdate } = {}) {
  await Promise.all(
    (accounts || []).map(async (account) => {
      const update = (patch) => onUpdate?.(account.id, patch)
      try {
        const found = await findAccountSites(account.id, { onState: (state) => update({ state }) })
        const state = !found.searched ? 'already' : found.siteCount ? 'found' : 'none'
        update({ state, siteCount: found.siteCount })
        if (found.siteCount) checkSitesInBackground(account.id)
      } catch (err) {
        console.warn('[accounts] batch site search', account.id, err)
        update({ state: 'failed', error: err.message || 'The site search failed' })
      }
    }),
  )
}

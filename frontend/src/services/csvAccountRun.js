/**
 * The Add account CSV upload, as one run shared by every Add account drawer, kept in this
 * browser (localStorage) so a refresh does not lose it.
 *
 * Each company (row) goes: waiting → checking (domain and US facilities) → no_website | not_us
 * | ready → queued → searching (the site search) → found | already | none | failed.
 * Every change is saved. After a refresh, the first drawer that mounts calls resumeCsvRun():
 *   - rows still waiting or checking are checked again;
 *   - rows checked but not added yet are added;
 *   - rows added but not searched yet are searched;
 *   - a row that was searching when the page went away: its search request may still finish on
 *     the server, so we wait until SEARCH_MAX_MS after it started, then count the sites it
 *     saved. With sites, it is found (and dated); without, the search runs again.
 * Only one tab runs a run: the running tab writes a heartbeat; another tab takes over only
 * when the heartbeat is older than STALE_MS (or the running tab closed).
 * The warehouse checks still run in the background, as before, and are not resumed here (the
 * sites still without a check are checked when the account is opened on Discover).
 */

import { useSyncExternalStore } from 'react'
import { message } from 'antd'
import { apiPost } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'
import { mapWithConcurrency } from '../lib/mapWithConcurrency.js'
import { capture } from '../lib/analytics.js'
import { addAccounts } from '../api/accounts.js'
import { normalizeDomain } from '../utils/domain.js'
import { refreshTeamPlanContext } from '../plans/index.js'
import { checkDomainReachable, markAccountSitesSearched, siteDiscoveryFreshness } from './accountSiteDiscovery.js'
import { checkSitesInBackground, findAccountSites } from './accountSiteJobs.jsx'
import { checkUsPresence } from './usPresence.js'
import { checkWarehousingCompany, isWarehousingUsable } from './warehousingCompany.js'

const KEY = 'abm.addAccountCsvRun'
const TAB = Math.random().toString(36).slice(2)
const HEARTBEAT_MS = 4000
const STALE_MS = 15000
// Longer than a Supabase function may run (400 s), so a search sent before a refresh is over.
const SEARCH_MAX_MS = 6.5 * 60 * 1000
// A run older than this is not resumed (it is still shown until the user clears it).
const RESUME_MAX_MS = 24 * 60 * 60 * 1000

export const FINAL_STATES = new Set(['no_website', 'not_us', 'outside_icp', 'found', 'already', 'none', 'failed'])

let run = load()
let running = false
let heartbeat = 0
const listeners = new Set()
// The mounted drawers: each is told when accounts are added (the Accounts list loads again).
const onAddedHooks = new Set()

function load() {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) || 'null')
    return value && Array.isArray(value.rows) ? value : null
  } catch {
    return null
  }
}

function save() {
  try {
    if (run) localStorage.setItem(KEY, JSON.stringify(run))
    else localStorage.removeItem(KEY)
  } catch {
    // Storage full or blocked: the run goes on, it just cannot be resumed.
  }
  listeners.forEach((listener) => listener())
}

// The page is closing (refresh, close, another site). From then on nothing is saved: the
// requests the browser cuts off fail, and those failures must not be stored as results.
let leaving = false

function setRun(next) {
  if (leaving) return
  run = next
  save()
}

function updateRow(domain, patch) {
  if (!run) return
  setRun({ ...run, rows: run.rows.map((row) => (row.domain === domain ? { ...row, ...patch } : row)) })
}

function beat() {
  if (run) setRun({ ...run, owner: TAB, beatAt: Date.now() })
}

function startHeartbeat() {
  beat()
  window.clearInterval(heartbeat)
  heartbeat = window.setInterval(beat, HEARTBEAT_MS)
}

function stopHeartbeat() {
  window.clearInterval(heartbeat)
  heartbeat = 0
  if (run?.owner === TAB) setRun({ ...run, owner: null, beatAt: 0 })
}

// The page is going away: save nothing more, and let the next page (or another tab) take over
// at once. beforeunload and pagehide come before the browser cuts off the page's requests.
function leave() {
  if (leaving) return
  if (running && run) {
    run = { ...run, owner: null, beatAt: 0 }
    try {
      localStorage.setItem(KEY, JSON.stringify(run))
    } catch {
      // ignore
    }
  }
  leaving = true
  // Still here after 30 s: the page did not close after all (the navigation was cancelled).
  window.setTimeout(() => {
    leaving = false
    if (running) startHeartbeat()
  }, 30000)
}
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', leave)
  window.addEventListener('pagehide', leave)
  // Back from the browser's page cache (the page did not unload after all): carry on.
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return
    leaving = false
    if (running) startHeartbeat()
  })
  // Another tab changed the run: show its rows here too.
  window.addEventListener('storage', (event) => {
    if (event.key !== KEY) return
    run = load()
    listeners.forEach((listener) => listener())
  })
}

function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The run (or null), live: `{ teamId, startedAt, skipped, rows, finished }`. */
export function useCsvRun() {
  return useSyncExternalStore(subscribe, () => run)
}

/** A drawer hears about the accounts a CSV adds (it reloads its list). Returns the undo. */
export function listenCsvRunAdded(hook) {
  onAddedHooks.add(hook)
  return () => onAddedHooks.delete(hook)
}

/** Forget the run (Done, or Upload another CSV). Not while it runs in this tab. */
export function clearCsvRun() {
  if (running) return
  setRun(null)
}

/** Counts for the summary line. */
export function csvRunCounts(rows) {
  const counts = { total: rows.length, finished: 0, searching: 0, waiting: 0, notAdded: 0 }
  for (const row of rows) {
    if (FINAL_STATES.has(row.state)) counts.finished += 1
    if (row.state === 'no_website' || row.state === 'not_us') counts.notAdded += 1
    if (row.state === 'searching') counts.searching += 1
    if (['waiting', 'checking', 'ready', 'queued'].includes(row.state)) counts.waiting += 1
  }
  return counts
}

/** Start a new run for a parsed CSV: rows [{ domain, name }], skipped (rows left out). */
export async function startCsvRun(rows, { skipped = 0 } = {}) {
  if (running) throw new Error('A CSV upload is already running.')
  const teamId = await getTeamId()
  setRun({
    teamId,
    startedAt: Date.now(),
    skipped,
    finished: false,
    rows: rows.map((row) => ({ domain: row.domain, name: row.name || '', state: 'waiting' })),
  })
  return drive({ resumed: false })
}

/** Carry on a run left unfinished by a refresh (or a closed tab). Safe to call often. */
export async function resumeCsvRun() {
  if (running || !run || run.finished) return
  if (Date.now() - (run.startedAt || 0) > RESUME_MAX_MS) return
  if (run.owner && run.owner !== TAB && Date.now() - (run.beatAt || 0) < STALE_MS) return
  const teamId = await getTeamId().catch(() => null)
  if (!teamId || teamId !== run.teamId) return
  if (running) return
  capture('account csv resumed', { count: run.rows.length })
  await drive({ resumed: true })
}

/** Sites the account got since `since` (ms): the site search's work. */
async function sitesSince(accountId, since) {
  return (await apiPost('/account-checks/sites-since', { accountId, since: new Date(since).toISOString() })) || 0
}

async function searchRow(row) {
  const accountId = row.accountId
  // Searching when the page went away: let that search end, then see what it saved.
  if (row.state === 'searching' && row.searchStartedAt) {
    const wait = row.searchStartedAt + SEARCH_MAX_MS - Date.now()
    if (wait > 0) await new Promise((done) => setTimeout(done, wait))
    if ((await sitesSince(accountId, row.searchStartedAt).catch(() => 0)) > 0) {
      await markAccountSitesSearched(accountId).catch(() => {})
      const { siteCount } = await siteDiscoveryFreshness(accountId)
      updateRow(row.domain, { state: 'found', siteCount })
      checkSitesInBackground(accountId)
      return
    }
  }
  try {
    const wh = row.warehousingCompany
      ? { warehousingCompany: row.warehousingCompany }
      : await checkWarehousingCompany(row.name, row.domain, { accountId, refresh: true })
    if (!isWarehousingUsable(wh.warehousingCompany)) {
      updateRow(row.domain, { state: 'outside_icp', warehousingCompany: wh.warehousingCompany })
      return
    }
    const found = await findAccountSites(accountId, {
      onState: (state) =>
        updateRow(row.domain, state === 'searching' ? { state, searchStartedAt: Date.now() } : { state }),
    })
    const state = !found.searched ? 'already' : found.siteCount ? 'found' : 'none'
    updateRow(row.domain, { state, siteCount: found.siteCount })
    if (found.siteCount) checkSitesInBackground(accountId)
  } catch (err) {
    console.warn('[accounts] CSV site search', accountId, err)
    updateRow(row.domain, { state: 'failed', error: err.message || 'The site search failed' })
  }
}

async function drive({ resumed }) {
  running = true
  startHeartbeat()
  try {
    // 1. The domain leads somewhere, and the company has US facilities (the site search finds
    //    US facilities only).
    const toCheck = run.rows.filter((row) => row.state === 'waiting' || row.state === 'checking')
    await mapWithConcurrency(toCheck, 6, async (row) => {
      updateRow(row.domain, { state: 'checking' })
      if (!(await checkDomainReachable(row.domain)).ok) return updateRow(row.domain, { state: 'no_website' })
      const wh = await checkWarehousingCompany(row.name, row.domain, { refresh: true })
      updateRow(row.domain, { warehousingCompany: wh.warehousingCompany })
      const us = await checkUsPresence(row.name, row.domain)
      if (us.usSites === 'no') return updateRow(row.domain, { state: 'not_us' })
      return updateRow(row.domain, { state: 'ready' })
    })
    if (toCheck.length) capture('account us check', { source: 'csv', count: toCheck.length, resumed })

    // 2. Add the accounts that passed.
    const toAdd = run.rows.filter((row) => row.state === 'ready' && !row.accountId)
    if (toAdd.length) {
      const created = await addAccounts(toAdd, { notify: false, startResearch: false })
      const idOf = new Map(created.map((account) => [normalizeDomain(account.account_domain), String(account.id)]))
      for (const row of toAdd) {
        const accountId = idOf.get(row.domain)
        const meta = idOf.get(row.domain)
          ? created.find((account) => normalizeDomain(account.account_domain) === row.domain)
          : null
        updateRow(
          row.domain,
          accountId
            ? {
                accountId,
                state: 'queued',
                warehousingCompany: meta?.warehousingCompany || 'unknown',
              }
            : { state: 'failed', error: 'Could not add this account.' },
        )
      }
      capture('account added', { source: 'csv', count: created.length, resumed })
      const plan = await refreshTeamPlanContext().catch(() => null)
      for (const hook of onAddedHooks) {
        await Promise.resolve(hook(plan, { bulk: true, count: created.length })).catch((err) =>
          console.warn('[accounts] CSV added', err),
        )
      }
    }

    // 3. Find each account's sites (two searches at a time, see accountSiteJobs).
    const toSearch = run.rows.filter((row) => row.accountId && ['ready', 'queued', 'searching'].includes(row.state))
    await Promise.all(toSearch.map((row) => searchRow(row)))

    // Finished only when every company is: otherwise the next page load carries on.
    if (leaving || !run.rows.every((row) => FINAL_STATES.has(row.state))) return
    setRun({ ...run, finished: true })
    const added = run.rows.filter((row) =>
      ['found', 'already', 'none', 'outside_icp'].includes(row.state),
    ).length
    if (added) message.success(`Added ${added} ${added === 1 ? 'account' : 'accounts'}`)
  } catch (err) {
    if (leaving) return
    console.error('[accounts] CSV upload', err)
    message.error(err.message || 'Failed to add accounts')
    // Rows not finished stay as they are: the next resume (or refresh) carries on from there.
  } finally {
    running = false
    stopHeartbeat()
  }
}

/** True while a tab (this one or another) is working on the run: its heartbeat is fresh. */
export function csvRunActive(value = run) {
  return Boolean(value && !value.finished && value.owner && Date.now() - (value.beatAt || 0) < STALE_MS)
}

/**
 * One queue of warehouse checks (checkPlace) for our sites, shared by the
 * Discover map and the Add account flow.
 *
 * - A check for a site runs once at a time: a second caller waits for the same run.
 * - A finished result is kept for this browser session, so a pin opened after a
 *   background check shows the result at once instead of checking again.
 * - The result is saved on the site (saveSiteCheck) before the check counts as finished.
 * - Background checks run at most BACKGROUND_LIMIT at a time; a pin opened by the
 *   user starts its check at once.
 * - needsSiteCheck: a site with stored warehouse_evidence (any age), or a check in the
 *   last EVIDENCE_MAX_AGE_DAYS days that found no warehouse, is not checked in the background.
 */

import { checkPlace } from './checkPlace.js'
import { getPlaceDetails } from './places.js'
import { EVIDENCE_MAX_AGE_DAYS, saveSiteCheck } from '../../api/discoveryMapSites.js'

const BACKGROUND_LIMIT = 4
const DAY_MS = 24 * 60 * 60 * 1000
// A check that has not answered by then counts as failed, so one stuck request cannot
// hold a place in the line forever. A failed check saves nothing and is tried again later.
const CHECK_TIMEOUT_MS = 2 * 60 * 1000

const running = new Map()
const finished = new Map()
const waiting = []
const queued = new Map()
let active = 0

/** True when the site has no warehouse_evidence and no recent check that found no warehouse. */
export function needsSiteCheck(site) {
  if (!site?.siteId || site.hasEvidence || finished.has(site.siteId)) return false
  const at = Date.parse(site.lastCheck?.checked_at || '')
  return !(Number.isFinite(at) && Date.now() - at < EVIDENCE_MAX_AGE_DAYS * DAY_MS)
}

/** The result of a check that already finished in this session, or null. */
export function finishedSiteCheck(siteId) {
  return finished.get(siteId) || null
}

async function runCheck(site, place) {
  let details = place
  if (!details && site.placeId) details = await getPlaceDetails(site.placeId).catch(() => null)
  return checkPlace(site.placeId, {
    place: {
      placeId: site.placeId,
      name: details?.name || site.name,
      address: site.address || details?.address || '',
      website: details?.website || site.website,
      mapsUri: details?.mapsUri || site.mapsUri,
      types: details?.types || [],
      primaryType: details?.primaryType || '',
      businessStatus: details?.businessStatus || '',
    },
  })
}

async function check(site, place) {
  let result
  let timer = 0
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('The check took too long.')), CHECK_TIMEOUT_MS)
  })
  try {
    result = await Promise.race([runCheck(site, place), timeout])
  } catch (err) {
    result = { status: 'unknown', failed: true, reason: err.message || 'The check did not finish.' }
  } finally {
    clearTimeout(timer)
  }
  if (!result.failed) {
    finished.set(site.siteId, result)
    site.check = result
    site.hasEvidence = result.status === 'warehouse'
    if (result.status !== 'warehouse') site.lastCheck = { status: result.status, checked_at: new Date().toISOString() }
    // Saved before the check counts as finished, so a page that reads the sites next sees it.
    await saveSiteCheck(site.siteId, result).catch((err) => console.warn('[discovery] could not save check', err))
  }
  return result
}

/**
 * Check one site now (Discover map shape: siteId, placeId, name, address, website, mapsUri).
 * Pass `place` when the Google details are already loaded. `force` checks again.
 * Never throws: a failed check comes back as `{ status: 'unknown', failed: true }`.
 */
export function runSiteCheck(site, { place = null, force = false } = {}) {
  const key = site.siteId
  if (!force && finished.has(key)) return Promise.resolve(finished.get(key))
  if (running.has(key)) return running.get(key)
  const run = check(site, place).finally(() => running.delete(key))
  running.set(key, run)
  return run
}

function nextInLine() {
  while (active < BACKGROUND_LIMIT && waiting.length) {
    const { site, resolve } = waiting.shift()
    active += 1
    runSiteCheck(site)
      .then(resolve)
      .finally(() => {
        active -= 1
        nextInLine()
      })
  }
}

/** Check a site in the background, behind the other background checks. */
export function queueSiteCheck(site) {
  const key = site.siteId
  if (finished.has(key)) return Promise.resolve(finished.get(key))
  if (running.has(key)) return running.get(key)
  if (queued.has(key)) return queued.get(key)
  const promise = new Promise((resolve) => {
    waiting.push({ site, resolve })
    nextInLine()
  }).finally(() => queued.delete(key))
  queued.set(key, promise)
  return promise
}

/** Check these sites in the background (only those needsSiteCheck lets through). */
export function checkSitesInBackground(sites) {
  return Promise.all((sites || []).filter(needsSiteCheck).map((site) => queueSiteCheck(site)))
}

/**
 * Area search — "warehouses around Atlanta".
 *
 * Point search anchors on one building and walks outward. That cannot answer a
 * metro-wide question: the anchor is ZIP-gated, and Places caps a bias circle
 * at 31 miles, so a metro never fits inside one search.
 *
 * So the model does the finding, and Google does the proving:
 *
 *   model names sites -> Places confirms each one exists -> warehouse check
 *
 * Each step is there for a measured reason:
 *
 * - The model is reliable about WHICH companies operate where, and unreliable
 *   about street numbers. In testing it put Americold's Atlanta site at 6150
 *   Xavier Dr (correct, per Americold's own page) and Amazon's DAT3 station in
 *   the wrong city under the wrong code. Never show a model-supplied address
 *   without confirming it.
 * - Verification queries the COMPANY AT the address, never the address alone.
 *   An address-only query geocodes the string you handed it and echoes it back,
 *   which confirms nothing and returns no business — no website, so nothing for
 *   the warehouse check to read.
 * - Google is not ground truth either. It placed Atlanta Best Cold Storage at
 *   126 Forest Pkwy when the company's own contact page says 16. So a differing
 *   house number is recorded, not fatal; the street and town carry the check.
 */

import { mapWithConcurrency } from '../../lib/mapWithConcurrency.js'
import { compactPlace, normalizeWebsite, searchPlaces, zipOf } from './places.js'
import { NeedsSpecificAddress } from './nearby.js'
import { loadPrompt } from './prompts.js'
import { fillPrompt } from './util.js'
import { researchJson } from './responses.js'
import { checkRelevance } from './relevance.js'

const CONCURRENCY = 6

/** Ask for more than we show — verification and the warehouse check both cut. */
const PROPOSE_MULTIPLIER = 3
const MIN_PROPOSED = 12
const MAX_PROPOSED = 24

/**
 * What to tell the research call when the user named a kind of site.
 *
 * A preference, never a restriction. Asking only for cold storage would make
 * the "All" facet a skewed sample of the area instead of a picture of it, and
 * a follow-up like "what else is around here?" would inherit that skew.
 */
const PREFERENCE = {
  distribution_center:
    'LEAD WITH distribution centers — sites shipping stock onward in bulk to stores, branches or other businesses. Give them most of the list, and still include other warehouse sites where they are notable.',
  fulfillment_center:
    'LEAD WITH fulfilment centres — sites picking and packing individual orders for the shoppers who ordered them, e-commerce and direct-to-consumer. Give them most of the list, and still include other warehouse sites where they are notable.',
  cold_storage:
    'LEAD WITH cold storage — refrigerated, chilled and frozen facilities, cold-chain operators, food and produce. Give them most of the list, and still include other warehouse sites where they are notable.',
  cross_dock:
    'LEAD WITH cross-dock and sortation sites — freight moving through with little or no storage, transloading, parcel and sortation hubs. Give them most of the list, and still include other warehouse sites where they are notable.',
  third_party_logistics:
    'LEAD WITH third-party logistics operators — companies warehousing and shipping OTHER companies\' goods under contract, public or multi-client warehousing. Give them most of the list, and still include other warehouse sites where they are notable.',
}

/** Already says where it is, so do not append a country to it. */
const US_NAMED = /\b(usa|u\.?s\.?a?|united states)\b/i

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['sites'],
  properties: {
    sites: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['company', 'street_address', 'city', 'submarket', 'source_url'],
        properties: {
          company: { type: 'string' },
          street_address: { type: 'string' },
          city: { type: 'string' },
          submarket: { type: 'string' },
          source_url: { type: 'string' },
        },
      },
    },
  },
}

const norm = (value) =>
  String(value || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()
const squash = (value) => norm(value).replace(/ /g, '')
const houseNumber = (value) => (norm(value).match(/^(\d+)\b/) || [])[1] || ''
const townOf = (address) => norm(String(address).split(',')[1] || '')

/** "Parkway"/"Pkwy" and "West Lake"/"Westlake" are the same street. */
function sameStreet(proposed, resolved) {
  const want = squash(String(proposed).replace(/^\d+\s*/, ''))
  if (want.length < 4) return false
  const got = squash(resolved)
  if (got.includes(want.slice(0, Math.min(10, want.length)))) return true

  const words = (value) => new Set(norm(value).split(' ').filter((w) => w.length > 2))
  const a = words(String(proposed).replace(/^\d+\s*/, ''))
  const b = words(resolved)
  if (!a.size) return false
  let hit = 0
  for (const word of a) if (b.has(word)) hit += 1
  return hit / a.size >= 0.5
}

/** Confirm one proposed site against Google. Returns null when it does not hold up. */
async function verifySite(site) {
  const query = `${site.company}, ${site.street_address}, ${site.city}`
  const [raw] = await searchPlaces(query, { maxResultCount: 1 }).catch(() => [])
  if (!raw) return null

  const place = compactPlace(raw)
  if (!/,\s*USA$/i.test(place.address)) return null
  if (place.lat === null || place.lng === null) return null
  if (!sameStreet(site.street_address, place.address)) return null

  const wanted = houseNumber(site.street_address)
  const found = houseNumber(place.address)

  return {
    ...place,
    sourceQuery: site.submarket,
    submarket: String(site.submarket || '').trim(),
    claimedAddress: `${site.street_address}, ${site.city}`,
    // Recorded, not fatal — Google's pin and the company's own page disagree
    // often enough that treating it as a rejection loses real sites.
    addressDisputed: Boolean(wanted && found && wanted !== found),
    modelSource: /^https?:\/\//i.test(site.source_url) ? site.source_url : '',
    town: townOf(place.address),
  }
}

/**
 * Order the sites so submarkets alternate rather than clustering.
 *
 * Ordering only — every site that passed the warehouse check is returned. It
 * cost a Places lookup and a web-grounded model call to confirm; throwing it
 * away to show a round number would waste both.
 */
function spreadBySubmarket(sites) {
  const lanes = new Map()
  for (const site of sites) {
    const key = site.submarket || 'other'
    if (!lanes.has(key)) lanes.set(key, [])
    lanes.get(key).push(site)
  }
  const ordered = []
  let took = true
  while (took) {
    took = false
    for (const queue of lanes.values()) {
      if (!queue.length) continue
      ordered.push(queue.shift())
      took = true
    }
  }
  return ordered
}

/**
 * Check the area is somewhere we can actually search, before spending a
 * minute researching it.
 *
 * Point search gets this free — it needs a US ZIP to gate on. An area has no
 * ZIP, so without this "warehouses around London" runs the full research call,
 * then loses every result at verification for not ending in USA, and reports a
 * vague failure a minute later.
 */
/**
 * What to call the area we are about to search.
 *
 * Normally Google's own name is better: it turns "Birmingham" into
 * "Birmingham, AL, USA" and settles which one we mean. But it only knows
 * districts it has a record of — "downtown Atlanta" and "south Dallas" survive,
 * "northeast Atlanta" collapses to plain "Atlanta". Taking Google's name
 * blindly there throws away the half the user cared about and researches the
 * whole metro instead.
 *
 * So: use Google's name when it still contains what they asked for, otherwise
 * keep their words and borrow only the state and country.
 */
function areaLabel(asked, resolved) {
  const flat = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  if (flat(resolved).includes(flat(asked))) return resolved

  // Borrow the state only when they have not named one. Someone who already
  // wrote "Lisbon, Wisconsin" has said where it is, and Google's "WI" on top
  // of that reads as "Lisbon, Wisconsin, WI, USA".
  const qualified = asked.includes(',')
  const region = resolved
    .split(',')
    .slice(qualified ? -1 : -2)
    .map((part) => part.trim())
    .filter(Boolean)
    // Never repeat a word they already wrote — "Atlanta, USA" must not become
    // "Atlanta, USA, USA".
    .filter((part) => !flat(asked).split(' ').includes(flat(part)))

  return region.length ? `${asked}, ${region.join(', ')}` : asked
}

async function resolveArea(name) {
  // Ask for the US one. Bare "Birmingham" resolves to England, "Paris" to
  // France and "London" to the UK — yet Alabama, Texas and Kentucky are the
  // ones a US-only tool is being asked about. Same fix as bare ZIPs, where
  // "90210" alone returns nothing and "90210 USA" returns Beverly Hills.
  const query = US_NAMED.test(name) ? name : `${name}, USA`
  const [raw] = await searchPlaces(query, { maxResultCount: 1 }).catch(() => [])
  if (!raw) throw new NeedsSpecificAddress(name, 'unknown')
  const place = compactPlace(raw)
  if (!/,\s*USA$/i.test(place.address)) {
    throw new NeedsSpecificAddress(name, 'not-us', place.address)
  }
  return place
}

export async function findAreaSites(area, { limit = 5, prefer = '', onProgress } = {}) {
  const name = String(area || '').trim()
  const count = Math.min(MAX_PROPOSED, Math.max(MIN_PROPOSED, limit * PROPOSE_MULTIPLIER))

  onProgress?.({ phase: 'locating', detail: name })
  const anchor = await resolveArea(name)
  const resolvedName = areaLabel(name, anchor.address)

  onProgress?.({ phase: 'researching', detail: `warehouse operators around ${name}` })
  const { data } = await researchJson(
    fillPrompt(loadPrompt('area'), {
      AREA: resolvedName,
      COUNT: count,
      PREFERENCE: PREFERENCE[prefer] || '',
    }),
    { schema: SCHEMA, maxSearches: 12 },
  )

  const proposed = Array.isArray(data?.sites) ? data.sites : []
  if (!proposed.length) {
    return { area: resolvedName, asked: name, proposed: 0, verified: 0, sites: [], submarkets: [] }
  }

  onProgress?.({ phase: 'confirming', detail: `${proposed.length} sites on the map` })
  const checked = await mapWithConcurrency(proposed, CONCURRENCY, verifySite)

  const seen = new Set()
  const verified = []
  for (const place of checked) {
    if (!place || seen.has(place.placeId)) continue
    seen.add(place.placeId)
    verified.push(place)
  }

  // The warehouse check reads a company's own site, so a place without one
  // cannot be verified either way.
  const checkable = verified.filter((place) => place.website)
  onProgress?.({ phase: 'verifying', detail: `${checkable.length} sites` })
  const verdicts = await mapWithConcurrency(checkable, CONCURRENCY, async (place) => ({
    place,
    verdict: await checkRelevance(place),
  }))

  const passed = verdicts
    .filter(({ verdict }) => verdict.isRelevant)
    .map(({ place, verdict }) => ({
      placeId: place.placeId,
      name: place.name,
      address: place.address,
      lat: place.lat,
      lng: place.lng,
      photoName: place.photoName,
      verified: true,
      submarket: place.submarket,
      facilityTypes: verdict.facilityTypes,
      zip: zipOf(place.address),
      website: normalizeWebsite(place.website),
      mapsUri: place.mapsUri,
      reason: verdict.reason,
      // Debug surface: what the model read, plus what the checker read.
      sources: [place.modelSource, ...(verdict.citations || [])].filter(Boolean).slice(0, 6),
      addressDisputed: place.addressDisputed,
      claimedAddress: place.claimedAddress,
    }))

  const sites = spreadBySubmarket(passed)
  return {
    area: resolvedName,
    asked: name,
    proposed: proposed.length,
    verified: verified.length,
    checked: checkable.length,
    accepted: passed.length,
    sites,
    submarkets: [...new Set(sites.map((s) => s.submarket).filter(Boolean))],
  }
}

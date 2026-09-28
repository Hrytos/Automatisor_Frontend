/**
 * Nearby warehouse sites — full port of Python `maps_recommender`.
 *
 * Flow, same as the original:
 *   1. Resolve the input address to a pin (coords + ZIP).
 *   2. Primary phase, ZIP required: expand 3/5/10/15 then +3 up to 31 miles,
 *      stopping as soon as 5 sites are accepted.
 *   3. Fallback phase if primary found fewer than 5: drop the ZIP rule and
 *      walk the same bands to fill the remaining slots.
 *   4. Rank band by band, nearest first inside each band.
 *
 * Each band: Google search -> cheap code filters -> web-grounded relevance
 * check on the survivors. A place is only ever sent to the model once.
 *
 * Distances are straight-line. Driving distance would mean a billed Routes
 * call for every place we find, and we discard most of them at the filters.
 */

import { mapWithConcurrency } from '../../lib/mapWithConcurrency.js'
import {
  MAX_BIAS_MILES,
  addressKey,
  haversineMiles,
  compactPlace,
  locationBias,
  normalizeWebsite,
  searchPlaces,
  zipOf,
} from './places.js'
import { checkRelevance } from './relevance.js'

const QUERIES = [
  'warehouse',
  'distribution center',
  'fulfillment center',
  'cold storage warehouse',
  'cross dock warehouse',
  'inventory storage warehouse',
]

/**
 * What to ask Google when the user named a kind of site.
 *
 * Six queries either way — these REPLACE the generic set rather than adding to
 * it, so a band costs exactly what it always did. Four are aimed at the ask and
 * two stay general, because a band that only looks for one thing comes back
 * blind when the area has none of it.
 *
 * Without this, point search asks the same six questions whatever you typed:
 * the general queries fill the five accepted slots and the search stops before
 * the asked-for kind surfaces. "Fulfillment centers near Austin" returned one.
 */
const QUERIES_FOR = {
  fulfillment_center: [
    'fulfillment center',
    'ecommerce fulfillment center',
    'order fulfillment warehouse',
    '3pl fulfillment center',
    'warehouse',
    'distribution center',
  ],
  distribution_center: [
    'distribution center',
    'regional distribution center',
    'wholesale distribution warehouse',
    'distribution warehouse',
    'warehouse',
    'fulfillment center',
  ],
  cold_storage: [
    'cold storage warehouse',
    'refrigerated warehouse',
    'frozen food warehouse',
    'cold chain logistics',
    'warehouse',
    'distribution center',
  ],
  cross_dock: [
    'cross dock warehouse',
    'transload facility',
    'sortation center',
    'freight consolidation warehouse',
    'warehouse',
    'distribution center',
  ],
  third_party_logistics: [
    '3pl warehouse',
    'third party logistics warehouse',
    'public warehouse',
    'contract logistics warehouse',
    'warehouse',
    'distribution center',
  ],
}

const EXCLUDED_PLACE_TEXT = [
  'ltl',
  'terminal',
  'service center',
  'brokerage',
  'corporate office',
  'flatbed',
  'retail',
  'storefront',
  'showroom',
  'commercial kitchen',
  'restaurant supply',
  // Rented storage space. These are name matches, so they stay narrow on
  // purpose — a bare "storage" would also kill "inventory storage warehouse"
  // and "cold storage", which are two of the queries we search with.
  'self storage',
  'self-storage',
  'selfstorage',
  'mini storage',
  'ministorage',
  'storage unit',
  'moving & storage',
  'moving and storage',
  'public storage',
  'extra space storage',
  'cubesmart',
  'life storage',
  'u-haul',
  'uhaul',
  // Movers and relocation firms. Most are only caught by the relevance check —
  // their names rarely say "moving" — but the obvious ones can stop here.
  'movers',
  'moving company',
  'moving services',
  'relocation',
  'van lines',
]

const PRIMARY_ACCEPTED_MINIMUM = 5
const RADIUS_BANDS_MILES = [3, 5, 10, 15]
const RADIUS_STEP_MILES = 3

/**
 * Where the bands stop — 31 miles, not the 50 this used to claim.
 *
 * Google clamps a locationBias circle to 50,000 m, so every band past ~31
 * miles asked for the identical circle and came back with nothing new. The
 * barren-band guard then spent six more Places queries per band discovering
 * that. Going further needs locationRestriction rectangles, not a bigger
 * number here.
 */
const MAX_SEARCH_RADIUS_MILES = Math.floor(MAX_BIAS_MILES)
const CONCURRENCY = 6

/**
 * Give up on a phase after this many consecutive bands yield no new candidate.
 *
 * Python has no such guard: when the input ZIP holds no qualifying warehouses,
 * the ZIP-required phase still walks every band to 50 miles, rejecting
 * everything for being in the wrong ZIP. That is ~90 Places calls that cannot
 * change the outcome. A ZIP does not keep producing new places forever, so
 * three empty bands in a row means the phase is done.
 */
const BARREN_BANDS_BEFORE_STOP = 3

/**
 * Internal rejection codes, and the sentence each one shows the user.
 *
 * Kept apart on purpose: the codes drive control flow, the text is customer
 * facing and says nothing about ZIP gating, radius bands or exclusion lists.
 */
const REJECTION_TEXT = {
  no_coordinates: 'Could not be placed on the map.',
  too_far: 'Further away than the others.',
  wrong_area: 'Not in the area you asked about.',
  closed: 'Permanently closed.',
  no_website: 'No website to verify it against.',
  not_warehouse: 'Not a warehouse business.',
}

/** Codes that widening the search can never reverse. */
const TERMINAL_CODES = new Set(['no_coordinates', 'closed', 'no_website', 'not_warehouse'])

function* expandingRadii() {
  for (const radius of RADIUS_BANDS_MILES) yield radius
  for (
    let radius = RADIUS_BANDS_MILES.at(-1) + RADIUS_STEP_MILES;
    radius <= MAX_SEARCH_RADIUS_MILES;
    radius += RADIUS_STEP_MILES
  ) {
    yield radius
  }
}

function rankingBands(maxRadius) {
  const bands = [...RADIUS_BANDS_MILES]
  for (
    let radius = RADIUS_BANDS_MILES.at(-1) + RADIUS_STEP_MILES;
    radius <= maxRadius;
    radius += RADIUS_STEP_MILES
  ) {
    bands.push(radius)
  }
  return bands
}

function assignedBand(distanceMiles, bands) {
  return bands.find((radius) => distanceMiles <= radius) ?? bands.at(-1)
}

/**
 * Order band by band; inside a band, nearest first.
 *
 * Ordering only — it never drops a site. The limit decides when to STOP
 * WIDENING, not how many to show: if the band that reached five happened to
 * verify eight, all eight are worth showing. Each one already cost a model
 * call.
 */
function rankByBands(sites, bands) {
  const ranked = []
  const seen = new Set()
  for (const radius of bands) {
    const inBand = sites
      .filter((site) => !seen.has(site.placeId) && site.distanceMiles <= radius)
      .sort((a, b) => a.distanceMiles - b.distanceMiles)
    for (const site of inBand) {
      ranked.push(site)
      seen.add(site.placeId)
    }
  }
  return ranked
}

/** Port of `_code_rejection_reason`. Order matters: too_far and wrong_area are provisional. */
function codeRejectionCode(place, { targetZip, requireZip, distanceMiles, radius }) {
  if (place.lat === null || place.lng === null) return 'no_coordinates'
  if (distanceMiles > radius) return 'too_far'
  if (requireZip && zipOf(place.address) !== targetZip) return 'wrong_area'
  if (place.businessStatus && place.businessStatus !== 'OPERATIONAL') return 'closed'
  if (!place.website) return 'no_website'
  const text = `${place.name} ${place.types.join(' ')}`.toLowerCase()
  if (EXCLUDED_PLACE_TEXT.some((term) => term && text.includes(term))) return 'not_warehouse'
  return ''
}

async function fetchBand({ anchor, anchorKey, radius, known, queries, onProgress }) {
  const batches = await Promise.all(
    queries.map((query) =>
      searchPlaces(query, { locationBias: locationBias(anchor, radius) })
        .then((places) => ({ query, places }))
        .catch(() => ({ query, places: [] })),
    ),
  )

  const fresh = []
  for (const { query, places } of batches) {
    for (const raw of places) {
      const place = compactPlace(raw)
      if (!place.placeId || place.placeId === anchor.placeId) continue
      if (addressKey(place.address) === anchorKey) continue
      if (known.has(place.placeId)) continue
      known.set(place.placeId, { ...place, sourceQuery: query })
      fresh.push(known.get(place.placeId))
    }
  }

  // Free and instant, so every place gets one and nothing waits on the network.
  for (const place of fresh) {
    place.distanceMiles =
      place.lat === null || place.lng === null
        ? Infinity
        : Math.round(haversineMiles(anchor, place) * 10) / 10
  }

  return fresh.length
}

async function runSearchPhase({
  anchor,
  anchorKey,
  targetZip,
  requireZip,
  queries,
  stopWhenAccepted,
  accepted,
  known,
  rejected,
  checked,
  onProgress,
}) {
  const searchedBands = []
  let current = accepted
  let barrenBands = 0

  for (const radius of expandingRadii()) {
    searchedBands.push(radius)
    const bands = rankingBands(radius)

    onProgress?.({ phase: 'searching', detail: `within ${radius} miles` })
    await fetchBand({ anchor, anchorKey, radius, known, queries, onProgress })

    const acceptedIds = new Set(current.map((site) => site.placeId))
    const candidates = []
    for (const [placeId, place] of known) {
      if (acceptedIds.has(placeId) || checked.has(placeId)) continue
      if (TERMINAL_CODES.has(rejected.get(placeId)?.code)) continue

      const code = codeRejectionCode(place, {
        targetZip,
        requireZip,
        distanceMiles: place.distanceMiles,
        radius,
      })
      if (code) {
        rejected.set(placeId, {
          name: place.name,
          address: place.address,
          code,
          reason: REJECTION_TEXT[code],
        })
        continue
      }
      rejected.delete(placeId)
      candidates.push(place)
    }
    candidates.sort((a, b) => a.distanceMiles - b.distanceMiles)

    barrenBands = candidates.length ? 0 : barrenBands + 1

    if (candidates.length) {
      onProgress?.({ phase: 'verifying', detail: `${candidates.length} sites` })
      for (const place of candidates) checked.add(place.placeId)

      const verdicts = await mapWithConcurrency(candidates, CONCURRENCY, async (place) => ({
        place,
        verdict: await checkRelevance(place),
      }))

      for (const { place, verdict } of verdicts) {
        if (!verdict.isRelevant) {
          rejected.set(place.placeId, {
            name: place.name,
            address: place.address,
            reason: verdict.reason,
          })
          continue
        }
        current.push({
          placeId: place.placeId,
          name: place.name,
          address: place.address,
          lat: place.lat,
          lng: place.lng,
          photoName: place.photoName,
          website: normalizeWebsite(place.website),
          zip: zipOf(place.address),
          zipMatch: zipOf(place.address) === targetZip,
          mapsUri: place.mapsUri,
          distanceMiles: place.distanceMiles,
          radiusMiles: assignedBand(place.distanceMiles, bands),
          siteType: verdict.siteType || place.sourceQuery,
          facilityTypes: verdict.facilityTypes,
          reason: verdict.reason,
          citations: verdict.citations,
        })
      }
    }

    current = rankByBands(current, bands)
    if (current.length >= stopWhenAccepted) break
    if (barrenBands >= BARREN_BANDS_BEFORE_STOP) {
      onProgress?.({ phase: 'searching', detail: 'no more nearby' })
      break
    }
  }

  return { accepted: current, searchedBands }
}

/**
 * Google formats every US result with this suffix. The pipeline gates on
 * 5-digit ZIPs, so it is US-only by construction — and a query Google matches
 * abroad has to be caught, not searched. "78901" is not a US ZIP; left alone,
 * Places answers with 789 01 Zábřeh, Czechia and the run proceeds quietly in
 * the wrong country.
 */
const US_ADDRESS = /,\s*USA$/i
const BARE_ZIP = /^\d{5}$/

/**
 * Does the first line of an address name a road rather than a place?
 *
 * Only spelled-out street words, never the abbreviations — a bare "st" or "dr"
 * would read "St Louis" and "Dr Phillips" as streets. Asking for a building
 * number only makes sense once we know we matched a road.
 */
const STREET_LINE =
  /^\d+\s|\b(street|avenue|road|boulevard|lane|drive|highway|freeway|parkway|turnpike|court|place|terrace|circle|loop|trail|plaza|square|row|walk|way)\b/i

/**
 * Thrown when the anchor is not something we can search from. The chat layer
 * turns each kind into a different question rather than an error.
 *
 * kind:
 *   'unknown'    Places returned nothing — a typo, or too vague to match.
 *   'bad-zip'    They typed a 5-digit number that is not a US ZIP.
 *   'not-us'     It matched, but outside the US.
 *   'too-broad'  A real US place with no single ZIP — a city or a state.
 *   'no-zip'     Found, but it spans many ZIPs — a whole road, say. We know
 *                what they meant and need one more detail, which is a very
 *                different ask from "I could not find that".
 */
export class NeedsSpecificAddress extends Error {
  constructor(input, kind, resolved = '') {
    super(`Anchor "${input}" is ${kind}${resolved ? ` (matched ${resolved})` : ''}.`)
    this.name = 'NeedsSpecificAddress'
    this.input = input
    this.kind = kind
    this.resolved = resolved
  }
}

/**
 * Turn a typed location into a pin we can search from, or say why we cannot.
 *
 * Split out from findNearbySites so the chat layer can screen several
 * locations before offering them as a choice — offering an anchor we would
 * then refuse is worse than not offering it.
 */
export async function resolveAnchor(address) {
  const input = String(address || '').trim()
  const typedBareZip = BARE_ZIP.test(input)

  // A bare ZIP has to be qualified. Places answers "60601" and "78752" fine but
  // returns NOTHING for "90210" or "10001", and sends "78901" to the Czech
  // Republic. Appending the country fixes the blanks and keeps the ones that
  // already worked identical.
  const anchorQuery = typedBareZip ? `${input} USA` : input

  const [anchorRaw] = await searchPlaces(anchorQuery, { maxResultCount: 1 })
  if (!anchorRaw) throw new NeedsSpecificAddress(input, typedBareZip ? 'bad-zip' : 'unknown')

  const anchor = compactPlace(anchorRaw)
  if (anchor.lat === null || anchor.lng === null) {
    throw new NeedsSpecificAddress(input, 'unknown')
  }

  if (!US_ADDRESS.test(anchor.address)) {
    throw new NeedsSpecificAddress(input, typedBareZip ? 'bad-zip' : 'not-us', anchor.address)
  }

  const zip = zipOf(anchor.address)
  if (!zip) {
    // No ZIP means Google answered with something that spans many of them.
    // What we ask for next depends on WHAT it answered with, not on what was
    // typed: a road needs a building number, a town or a state needs a street
    // or a ZIP. Asking a road-shaped question about "Atlanta, TX" — or a
    // town-shaped one about "Boulevard NE" — sends the user in circles.
    const firstLine = anchor.address.split(',')[0].trim()
    throw new NeedsSpecificAddress(
      input,
      STREET_LINE.test(firstLine) ? 'no-zip' : 'too-broad',
      anchor.address,
    )
  }

  // They typed a ZIP and Google answered with a different one — a typo that
  // happened to match something. Searching it would silently answer a question
  // they did not ask.
  if (typedBareZip && zip !== input) {
    throw new NeedsSpecificAddress(input, 'bad-zip', anchor.address)
  }

  return { anchor, zip }
}

export async function findNearbySites(address, { limit = 5, prefer = '', onProgress } = {}) {
  const input = String(address || '').trim()
  onProgress?.({ phase: 'locating', detail: input })
  const { anchor, zip: targetZip } = await resolveAnchor(input)

  const anchorKey = addressKey(anchor.address)
  const queries = QUERIES_FOR[prefer] || QUERIES
  const known = new Map()
  const rejected = new Map()
  const checked = new Set()
  const searchedBands = []

  const primary = await runSearchPhase({
    anchor,
    anchorKey,
    targetZip,
    requireZip: true,
    queries,
    stopWhenAccepted: PRIMARY_ACCEPTED_MINIMUM,
    accepted: [],
    known,
    rejected,
    checked,
    onProgress,
  })
  searchedBands.push(...primary.searchedBands)

  let accepted = primary.accepted
  const fallbackUsed = accepted.length < PRIMARY_ACCEPTED_MINIMUM
  if (fallbackUsed) {
    onProgress?.({ phase: 'widening', detail: 'looking further out' })
    const fallback = await runSearchPhase({
      anchor,
      anchorKey,
      targetZip,
      requireZip: false,
      queries,
      stopWhenAccepted: limit,
      accepted,
      known,
      rejected,
      checked,
      onProgress,
    })
    accepted = fallback.accepted
    for (const radius of fallback.searchedBands) {
      if (!searchedBands.includes(radius)) searchedBands.push(radius)
    }
  }

  const maxRadius = searchedBands.at(-1) ?? RADIUS_BANDS_MILES.at(-1)
  const sites = rankByBands(accepted, rankingBands(maxRadius))

  return {
    resolvedAddress: anchor.address,
    zip: targetZip,
    radiusMiles: maxRadius,
    radiusBands: searchedBands,
    fallbackUsed,
    sites,
    fetched: known.size,
    checked: checked.size,
  }
}

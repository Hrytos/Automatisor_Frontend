/**
 * Chat orchestrator: query in, answer out.
 *
 *   query -> classify (one check) -> nearby_sites ? run full pipeline : short reply
 *
 * The nearby run is the complete pipeline including the web-grounded relevance
 * check, so a turn takes tens of seconds. `onProgress` is how the UI keeps the
 * user company while it works.
 *
 * Conversation memory lives in the CALLER, not here. The client sends back the
 * recent turns as `history` and we hand them to the classifier, which is the
 * only step that needs them — the search itself always runs against one
 * resolved anchor. Nothing is stored server-side, so a restart loses nothing
 * and two browsers never share a thread.
 */

import { classify } from './intent.js'
import { NeedsSpecificAddress, findNearbySites, resolveAnchor } from './nearby.js'
import { findAreaSites } from './area.js'
import { mapWithConcurrency } from '../../lib/mapWithConcurrency.js'

const LIMIT = 5

/**
 * How many named locations we will resolve before offering a choice.
 *
 * One Places lookup each, so a pasted column of fifty ZIPs would be fifty
 * calls before the user has picked anything. Ten covers every real message and
 * bounds the cost; anything past that is trimmed and said out loud.
 */
const MAX_SCREENED = 10

/** How we name a requested kind in a sentence. */
const TYPE_LABEL = {
  distribution_center: ['distribution center', 'distribution centers'],
  fulfillment_center: ['fulfillment center', 'fulfillment centers'],
  cold_storage: ['cold storage site', 'cold storage sites'],
  cross_dock: ['cross-dock site', 'cross-dock sites'],
  third_party_logistics: ['3PL', '3PLs'],
}

const nameFor = (wanted, n) => {
  const pair = TYPE_LABEL[wanted]
  return pair ? pair[n === 1 ? 0 : 1] : ''
}

/**
 * Narrow a result to the kind the user asked for, and say what happened.
 *
 * We always SEARCH for everything — the kind is a preference, never a
 * restriction — but we return only what we show. Keeping the non-matching
 * sites would leave the sentence saying 11 while the list held 13, and
 * nothing in the UI can reach them anyway.
 *
 * When nothing matches we return the whole list and say so, because an empty
 * result is a worse answer than a broader one.
 */
function narrowToType(sites, wanted, where, { noun = 'facilities', tail = '' } = {}) {
  if (!TYPE_LABEL[wanted]) return { sites, text: `Showing ${sites.length} ${noun} ${where}.${tail}` }

  const matched = sites.filter((site) => (site.facilityTypes || []).includes(wanted))
  if (matched.length) {
    return {
      sites: matched,
      text: `Showing ${matched.length} ${nameFor(wanted, matched.length)} ${where}.${tail}`,
    }
  }
  return {
    sites,
    text: `I could not find ${nameFor(wanted, 2)} ${where} — showing the ${sites.length} ${noun} I did find.${tail}`,
  }
}

/**
 * Turn an unusable anchor into a question.
 *
 * These strings are user-facing, so they say nothing about how the search
 * works — no ZIP gating, no provider names, no radius bands. Each kind gets a
 * different sentence, because "I cannot find that" and "that covers too much
 * ground" ask the user for completely different things. Saying the wrong one
 * is how a conversation gets stuck: the earlier build told someone their
 * mistyped ZIP "covers a lot of ground", so they kept sending it back.
 */
function askForSpecificAddress(err) {
  switch (err.kind) {
    case 'bad-zip':
      return `${err.input} is not a US ZIP code I can find — I think it is a typo. Could you check it and send another, or give me a street address instead?`
    case 'not-us':
      return `I can only search US locations, and "${err.input}" is not one. Give me a US city, address or ZIP.`
    case 'no-zip':
      return `I found ${err.resolved}, but it runs across too many ZIP codes for me to search from one point. Could you add a building number, or give me the ZIP?`
    case 'unknown':
      return `I could not find "${err.input}". Try writing it a different way — the street with the city after it, or the ZIP on its own.`
    default:
      return `"${err.input}" covers a lot of ground. Which part should I search? A street address works, or a ZIP.`
  }
}

/**
 * What to say about the locations we could not search, when we searched
 * another one anyway.
 *
 * "I skipped Atlanta" leaves the user nowhere. Every kind except a non-US
 * match can still be searched once they add one detail, so the note names the
 * problem and offers the next step instead of closing the door.
 */
function skippedNote(dropped) {
  const names = listNames(dropped)
  const every = dropped.length === 2 ? 'both' : 'all'
  const plural = dropped.length > 1
  const kinds = new Set(dropped.map((row) => row.kind))

  if (kinds.size === 1) {
    switch (dropped[0].kind) {
      case 'too-broad':
        return `${names} ${plural ? `${every} cover` : 'covers'} a large area — send me a street address or a ZIP there and I will check ${plural ? 'them' : 'it'} too.`
      case 'no-zip':
        return `${names} ${plural ? 'run' : 'runs'} across too many ZIP codes to search from one point — add a building number and I will check ${plural ? 'them' : 'it'} too.`
      case 'bad-zip':
        return `${names} ${plural ? 'are not ZIP codes' : 'is not a ZIP code'} I can find — check ${plural ? 'them' : 'it'} and I will search ${plural ? 'them' : 'it'} next.`
      case 'unknown':
        return `I could not find ${names} — write ${plural ? 'them' : 'it'} another way and I will check ${plural ? 'them' : 'it'} too.`
      case 'not-us':
        return `I left out ${names}: US locations are all I can search.`
      default:
        break
    }
  }
  return `I could not search ${names} yet — send ${plural ? 'them' : 'it'} to me with a street address or ZIP and I will check ${plural ? 'them' : 'it'}.`
}

/**
 * Why we could not search any of the locations they named.
 *
 * One rejected location just uses its own sentence. Several that failed the
 * same way share one: repeating "Which part should I search? A street address
 * works, or a ZIP." once per location reads like a stuck machine.
 */
function whyNoneWork(dropped) {
  if (dropped.length === 1) return dropped[0].why

  const names = listNames(dropped)
  const every = dropped.length === 2 ? 'both' : 'all'
  const kinds = new Set(dropped.map((row) => row.kind))
  if (kinds.size === 1) {
    switch (dropped[0].kind) {
      case 'too-broad':
        return `${names} ${every} cover a lot of ground. Give me a street address or a ZIP inside whichever one you want.`
      case 'bad-zip':
        return `${names} are not US ZIP codes I can find. Could you check them and send one again, or give me a street address?`
      case 'not-us':
        return `I could not find ${names} in the US, and US locations are all I can search.`
      case 'unknown':
        return `I could not find ${names}. Try writing them a different way — the street with the city after it, or the ZIP on its own.`
      default:
        break
    }
  }
  return dropped.map((row) => row.why).join(' ')
}

/**
 * The part of a result worth keeping on the assistant's turn.
 *
 * The stored message is only a headline sentence — "Showing 5 sites within 10
 * miles of …" — so without this the sites themselves are gone the moment the
 * turn ends, and nothing later can say anything about them.
 *
 * Shape notes: snake_case keys and a plain object, because this lands in the
 * `metadata` column on a chat message, the same way the main app stamps
 * `icp_site_ids` in src/api/abmChat.js. Null means there is nothing worth
 * keeping — a refusal or a clarifying question.
 */
export function resultMetadata(result) {
  if (!result) return null

  if (result.kind === 'sites') {
    return {
      kind: 'sites',
      resolved_address: result.resolvedAddress,
      zip: result.zip,
      radius_miles: result.radiusMiles,
      fallback_used: Boolean(result.fallbackUsed),
      sites: (result.sites || []).map((site) => ({
        place_id: site.placeId,
        name: site.name,
        address: site.address,
        zip: site.zip,
        lat: site.lat,
        lng: site.lng,
        distance_miles: site.distanceMiles,
        site_type: site.siteType,
        facility_types: site.facilityTypes || [],
        website: site.website,
        maps_uri: site.mapsUri,
        reason: site.reason,
        sources: site.citations || [],
      })),
    }
  }

  if (result.kind === 'area') {
    return {
      kind: 'area',
      area: result.area,
      submarkets: result.submarkets || [],
      proposed: result.proposed,
      verified_count: result.verified,
      sites: (result.sites || []).map((site) => ({
        // Google's id, set when Places confirmed the site GPT proposed.
        place_id: site.placeId,
        name: site.name,
        address: site.address,
        zip: site.zip,
        lat: site.lat,
        lng: site.lng,
        submarket: site.submarket,
        facility_types: site.facilityTypes || [],
        verified: true,
        address_disputed: Boolean(site.addressDisputed),
        claimed_address: site.claimedAddress || '',
        website: site.website,
        maps_uri: site.mapsUri,
        reason: site.reason,
        sources: site.sources || [],
      })),
    }
  }

  // A pending choice is worth keeping — the next turn is an answer to it.
  if (result.kind === 'choose') {
    return { kind: 'choose', locations: result.locations || [] }
  }

  return null
}

/** "Atlanta", or "Atlanta and Texas" — for naming what we left out. */
function listNames(rows) {
  const names = rows.map((row) => `"${row.input}"`)
  if (names.length === 1) return names[0]
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

export async function answer(
  query,
  { address: addressOverride = '', history = [], onProgress } = {},
) {
  const text = String(query || '').trim()
  if (!text) return { kind: 'message', text: 'Ask me to find sites near an address.' }

  onProgress?.({ phase: 'intent', detail: 'reading your question' })
  const intent = await classify(text, history)

  // Only 'other' stops here. Every search intent falls through to its branch.
  if (intent.intent === 'other') {
    return {
      kind: 'message',
      text: intent.reply || 'I can only find warehouse sites near an address right now.',
      intent: intent.intent,
    }
  }

  const chosen = String(addressOverride || '').trim()
  const locations = chosen ? [chosen] : intent.locations

  if (!locations.length) {
    return {
      kind: 'message',
      text: 'Which address should I search around?',
      intent: intent.intent,
      needsAddress: true,
    }
  }

  // A place too big to search from one point goes down the area path instead of
  // coming back as "that covers a lot of ground". Nothing is ZIP-gated here.
  if (intent.intent === 'area_sites') {
    const area = locations[0]
    let found
    try {
      found = await findAreaSites(area, {
        limit: LIMIT,
        prefer: intent.facilityType || '',
        onProgress,
      })
    } catch (err) {
      if (err instanceof NeedsSpecificAddress) {
        return {
          kind: 'message',
          intent: intent.intent,
          needsAddress: true,
          text: askForSpecificAddress(err),
        }
      }
      throw err
    }
    if (!found.sites.length) {
      return {
        kind: 'message',
        intent: intent.intent,
        needsAddress: true,
        text: `I could not confirm any warehouse sites around ${area}. Try a street address or a ZIP there and I will search outward from it.`,
      }
    }
    const narrowed = narrowToType(found.sites, intent.facilityType, `around ${found.area}`, {
      noun: 'confirmed facilities',
    })

    return {
      kind: 'area',
      intent: intent.intent,
      requestedType: intent.facilityType || '',
      area: found.area,
      proposed: found.proposed,
      verified: found.verified,
      checked: found.checked,
      accepted: found.accepted,
      submarkets: found.submarkets,
      sites: narrowed.sites,
      text: narrowed.text,
    }
  }

  let address = locations[0]
  let skipped = ''

  // One anchor per search. Naming several is a question, not a silent pick —
  // but only ever a question about locations we could actually search. Offering
  // "Atlanta" and then refusing it for being too broad wastes the user's turn.
  if (locations.length > 1) {
    const shortlist = locations.slice(0, MAX_SCREENED)
    onProgress?.({ phase: 'locating', detail: `checking ${shortlist.length} locations` })

    const screened = await mapWithConcurrency(shortlist, 5, async (place) => {
      try {
        const { anchor } = await resolveAnchor(place)
        return { input: place, ok: true, resolved: anchor.address }
      } catch (err) {
        if (err instanceof NeedsSpecificAddress) {
          return { input: place, ok: false, kind: err.kind, why: askForSpecificAddress(err) }
        }
        throw err
      }
    })

    const usable = screened.filter((row) => row.ok)
    const dropped = screened.filter((row) => !row.ok)

    if (!usable.length) {
      return {
        kind: 'message',
        intent: intent.intent,
        needsAddress: true,
        text: whyNoneWork(dropped),
      }
    }

    if (usable.length > 1) {
      const trimmed = locations.length - shortlist.length
      return {
        kind: 'choose',
        intent: intent.intent,
        locations: usable.map((row) => row.resolved),
        dropped: dropped.map((row) => row.input),
        text: [
          `I can search ${usable.length} of these — which should I start with?`,
          dropped.length ? `I left out ${listNames(dropped)}; ${dropped.length > 1 ? 'they are' : 'it is'} not specific enough yet.` : '',
          trimmed > 0 ? `That is the first ${shortlist.length} of the ${locations.length} you named.` : '',
        ]
          .filter(Boolean)
          .join(' '),
      }
    }

    // Exactly one survived. Asking "which one?" about a list of one is noise.
    address = usable[0].resolved
    if (dropped.length) skipped = ` ${skippedNote(dropped)}`
  }

  let result
  try {
    result = await findNearbySites(address, {
      limit: LIMIT,
      prefer: intent.facilityType || '',
      onProgress,
    })
  } catch (err) {
    if (err instanceof NeedsSpecificAddress) {
      return {
        kind: 'message',
        intent: intent.intent,
        needsAddress: true,
        text: askForSpecificAddress(err),
      }
    }
    throw err
  }

  if (!result.sites.length) {
    return {
      kind: 'message',
      text: `No warehouse sites passed the checks near ${result.resolvedAddress}.${skipped}`,
      intent: intent.intent,
    }
  }

  const narrowed = narrowToType(
    result.sites,
    intent.facilityType,
    `within ${result.radiusMiles} miles of ${result.resolvedAddress}`,
    { tail: skipped },
  )

  return {
    kind: 'sites',
    intent: intent.intent,
    requestedType: intent.facilityType || '',
    address,
    resolvedAddress: result.resolvedAddress,
    zip: result.zip,
    radiusMiles: result.radiusMiles,
    radiusBands: result.radiusBands,
    fallbackUsed: result.fallbackUsed,
    fetched: result.fetched,
    checked: result.checked,
    sites: narrowed.sites,
    skipped: skipped.trim(),
    text: narrowed.text,
  }
}

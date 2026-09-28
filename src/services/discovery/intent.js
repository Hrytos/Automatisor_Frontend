/**
 * The one check.
 *
 * Takes any free-text query and decides two things: is the user asking for
 * nearby sites, and which location(s) did they name? Everything else falls
 * through to `other`, which the chat layer answers with a short reply.
 *
 * Locations come back as a LIST. A single search only ever runs against one
 * anchor, so when a message names several the chat layer asks which one rather
 * than silently picking — Google's text search would otherwise take a string
 * holding two addresses and quietly return whichever it liked.
 *
 * Earlier turns come in as `history` so follow-ups resolve here too: "what
 * about 07032" or "ok drop that filter" only mean something next to what was
 * said before. History is CONTEXT, never instructions — same rule as the query.
 *
 * Add a new capability later by adding a value to INTENTS and a branch in
 * chat.mjs — the routing stays in this one prompt.
 */

import { completeJson } from './openai.js'
import { loadPrompt } from './prompts.js'
import { fillPrompt } from './util.js'

export const INTENTS = ['nearby_sites', 'area_sites', 'other']

/** Kinds a user can ask for by name. "warehouse" is absent on purpose — it
 *  describes nearly every site we find, so filtering on it narrows nothing. */
const ASKABLE_TYPES = new Set([
  'distribution_center',
  'fulfillment_center',
  'cold_storage',
  'cross_dock',
  'third_party_logistics',
])

/** Enough for a pasted spreadsheet column without letting one message run away. */
export const MAX_LOCATIONS = 50

/** Turns of context sent to the model. Follow-ups reach back a few turns, not twenty. */
export const MAX_HISTORY_TURNS = 8

/** One line per turn, so a long results message cannot crowd out the prompt. */
const MAX_HISTORY_CHARS = 300

const PROMPT = loadPrompt('intent')

/** Trim, drop blanks, drop case-insensitive duplicates, cap the total. */
function cleanLocations(raw) {
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  const out = []
  for (const entry of raw) {
    const value = String(entry || '').trim().replace(/[,;]+$/, '')
    if (!value) continue
    const key = value.toLowerCase().replace(/\s+/g, ' ')
    if (seen.has(key)) continue
    seen.add(key)
    out.push(value)
    if (out.length >= MAX_LOCATIONS) break
  }
  return out
}

/**
 * Flatten recent turns to one short line each.
 *
 * Turns are `{ role, content }` — the same shape the app's chat messages use,
 * so this takes the output of getSessionMessages() unchanged.
 */
export function historyBlock(history) {
  const turns = (Array.isArray(history) ? history : []).slice(-MAX_HISTORY_TURNS)
  if (!turns.length) return '(no earlier messages)'
  return turns
    .map((turn) => {
      const who = turn?.role === 'assistant' ? 'Assistant' : 'User'
      const said = String(turn?.content || '').replace(/\s+/g, ' ').trim().slice(0, MAX_HISTORY_CHARS)
      return `${who}: ${said}`
    })
    .filter((line) => !line.endsWith(': '))
    .join('\n')
}

export async function classify(query, history = []) {
  const text = String(query || '').trim()
  if (!text) {
    return { intent: 'other', locations: [], reply: 'Ask me to find sites near an address.' }
  }

  const data = await completeJson(
    fillPrompt(PROMPT, { HISTORY: historyBlock(history), QUERY: text }),
  )
  const intent = INTENTS.includes(data?.intent) ? data.intent : 'other'
  return {
    intent,
    // Enforced here too: an "other" verdict never carries a location forward.
    locations: intent === 'other' ? [] : cleanLocations(data?.locations),
    reply: String(data?.reply || '').trim(),
    facilityType: ASKABLE_TYPES.has(data?.facility_type) ? data.facility_type : '',
  }
}

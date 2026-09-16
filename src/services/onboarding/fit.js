/**
 * Onboarding step 2 — fit profile (browser orchestration + OpenAI proxy).
 */

import fitProfilePrompt from '../../prompts/onboarding/fit-profile.md?raw'
import { FIT_SCHEMA } from './schemas.js'
import { researchJson } from './responses.js'
import {
  hostOf,
  fillPrompt,
  cleanOfferingText,
  cleanLine,
  asText,
  citationLines,
  proofLines,
  siblingLines,
} from './util.js'

const LINE_SOURCE = new Set(['published', 'derived'])
const MAX_SEARCHES = 6

function normalizeCriteria(rows) {
  return (rows || [])
    .map((row) => ({
      line: cleanLine(row.line),
      source: LINE_SOURCE.has(row.source) ? row.source : 'derived',
      why: cleanOfferingText(row.why),
      url: String(row.url || '').trim(),
    }))
    .filter((row) => row.line)
}

export async function buildFitProfile({ domain, vendor, offering, siblings = [] }, { onProgress } = {}) {
  const host = hostOf(domain || offering?.source_url || vendor)
  if (!host) throw new Error('Enter a domain first.')
  if (!offering?.name && !offering?.title) throw new Error('Pick an offering first.')

  const offeringName = String(offering.name || offering.title || '').trim()
  onProgress?.({ phase: 'researching', detail: `fit profile for ${offeringName}` })
  const startedAt = Date.now()

  const prompt = fillPrompt(fitProfilePrompt, {
    VENDOR_NAME: String(vendor || '').trim() || host,
    VENDOR_DOMAIN: host,
    OFFERING_NAME: offeringName,
    SOURCE_URL: String(offering.source_url || '').trim(),
    OFFERING_DESCRIPTION: String(offering.description || '').trim() || '(none)',
    EXISTING_CITATIONS: citationLines(offering.citations),
    EXISTING_PROOF_POINTS: proofLines(offering.proof_points),
    SIBLING_OFFERINGS: siblingLines(siblings, offeringName),
  })

  const { data, searches, model } = await researchJson(prompt, {
    schema: FIT_SCHEMA,
    maxSearches: MAX_SEARCHES,
    retries: 1,
  })

  const goodFit = normalizeCriteria(data?.goodFit)
  const badFit = normalizeCriteria(data?.badFit)
  const name = cleanOfferingText(data?.name) || offeringName

  return {
    domain: host,
    vendor: String(vendor || '').trim(),
    mode: 'agent',
    name,
    description: String(offering.description || '').trim(),
    source_url: String(offering.source_url || '').trim(),
    goodFit,
    badFit,
    goodFitText: asText(goodFit),
    badFitText: asText(badFit),
    stats: { searches, goodFit: goodFit.length, badFit: badFit.length },
    error: goodFit.length || badFit.length ? null : cleanOfferingText(data?.note) || 'No fit lines returned',
    note: cleanOfferingText(data?.note),
    elapsedMs: Date.now() - startedAt,
    model,
  }
}

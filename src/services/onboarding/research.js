/**
 * Onboarding step 1 — vendor research (browser orchestration + OpenAI proxy).
 */

import findOfferingsPrompt from '../../prompts/onboarding/find-offerings.md?raw'
import { OFFERINGS_SCHEMA } from './schemas.js'
import { researchJson } from './responses.js'
import { hostOf, fillPrompt, cleanOfferingText } from './util.js'

const MAX_SEARCHES = 8

function normalizeOffering(offering) {
  return {
    ...offering,
    name: cleanOfferingText(offering.name),
    description: cleanOfferingText(offering.description),
    why: cleanOfferingText(offering.why),
    citations: (offering.citations || []).map((url) => String(url || '').trim()).filter(Boolean),
    proof_points: (offering.proof_points || []).map((point) => ({
      customer: cleanOfferingText(point.customer),
      result: cleanOfferingText(point.result),
      url: String(point.url || '').trim(),
    })),
  }
}

export async function researchVendor(domain, companyName, { onProgress } = {}) {
  const host = hostOf(domain)
  if (!host) throw new Error('Enter a domain first.')

  onProgress?.({ phase: 'researching', detail: 'searching vendor offerings…' })
  const startedAt = Date.now()

  const prompt = fillPrompt(findOfferingsPrompt, {
    VENDOR_NAME: String(companyName || '').trim() || host,
    VENDOR_DOMAIN: host,
  })

  const { data, searches, model } = await researchJson(prompt, {
    schema: OFFERINGS_SCHEMA,
    maxSearches: MAX_SEARCHES,
    retries: 1,
  })

  const offerings = (data?.offerings || []).map(normalizeOffering).filter((row) => row.name)

  return {
    domain: host,
    vendor: String(companyName || '').trim(),
    mode: 'agent',
    offerings,
    stats: {
      searches,
      returned: offerings.length,
    },
    error: offerings.length ? null : cleanOfferingText(data?.note) || 'No offerings found',
    note: cleanOfferingText(data?.note),
    elapsedMs: Date.now() - startedAt,
    model,
  }
}

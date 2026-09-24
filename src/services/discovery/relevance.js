/**
 * Per-candidate relevance check — the port of Python `MapsRelevanceClient`
 * plus `_relevance_prompt`.
 *
 * Google tells us a place looks like a warehouse. This asks the web whether the
 * *company* actually operates one, which is what catches the consultancy in an
 * industrial park and the food pantry called "Distribution Center".
 *
 * Fails closed: any error after retries returns not-relevant, same as Python.
 */

import { researchJson } from './responses.js'

/**
 * `sources` is in the schema on purpose.
 *
 * The Responses API drops url_citation annotations whenever a strict JSON
 * schema is set — the model still searches, we just never see what it read, so
 * the citations we collected off the payload were always an empty array. Asking
 * for the URLs as a field is the only way to get them back out.
 */
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['is_relevant', 'site_type', 'reason', 'sources'],
  properties: {
    is_relevant: { type: 'boolean' },
    site_type: { type: 'string' },
    reason: { type: 'string' },
    sources: {
      type: 'array',
      description: 'Every page you actually opened to reach this verdict.',
      items: { type: 'string' },
    },
  },
}

/** Keep real links only — a bare domain or a hallucinated fragment helps nobody. */
function cleanSources(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const entry of raw) {
    const url = String(entry || '').trim()
    if (!/^https?:\/\//i.test(url) || out.includes(url)) continue
    out.push(url)
    if (out.length >= 5) break
  }
  return out
}

function prompt(candidate) {
  return `Task:
Use web search to decide whether this Google Places result is a company-operated
physical warehouse site we should recommend. Verify against public sources,
preferably the company's official website/location page plus Google Maps or
credible business/property listings.

Candidate:
- Company name: ${candidate.name}
- Website/domain: ${candidate.website}
- Address: ${candidate.address}
- Google Maps URI: ${candidate.mapsUri}
- Google place type/query: ${candidate.sourceQuery}

Accept only if it is a warehouse, distribution center, fulfillment center,
cross-dock, cold-storage facility, or physical inventory/storage site.
The company and this place must both fit: a warehouse-looking building is not
enough if the company is actually a consulting, construction, professional
services, retail, restaurant, or office business.

Hard reject retail stores, terminals, LTL/service centers, brokerage offices,
corporate offices, flatbed locations, storefronts, showrooms,
commercial kitchens, restaurant supply stores, food pantries, consultants,
contractors, building/enclosure/engineering service firms, and other
non-warehouse service locations.

Also hard reject RENTED STORAGE SPACE — anywhere the business model is letting
customers put their own belongings or stock in a unit they rent. Self-storage,
mini-storage, storage units, lockers, container storage, vehicle/RV/boat
storage, and wine or document storage for the public all belong here, whatever
the sign says. Two tests: if a member of the public could rent a space there by
the month, reject it; if the operator does not handle, pick, or ship the goods
themselves, reject it.

Hard reject MOVING AND RELOCATION companies as well — movers, van lines,
commercial or office relocation firms, and facility-services companies whose
work is shifting a customer's furniture, equipment or assets from one place to
another. Warehousing goods in transit between moves is not a warehouse
operation, and neither is holding a client's furniture until they want it back.
Reject these even when the company describes the site as warehousing,
distribution, or secure storage, and even when it is plainly not self-storage.

Keep the distinction clear. A third-party logistics provider that stores and
moves ANOTHER COMPANY'S inventory as part of a fulfillment or distribution
operation IS a warehouse — accept it, because it runs an ongoing inventory
operation: receiving, putaway, picking, packing, shipping. A facility that rents
empty square footage and hands over a key is NOT, and neither is a mover that
parks a customer's belongings between jobs.

Do not rely only on the place type/query above. If web evidence says the company
mainly provides services or consulting rather than operating a warehouse,
reject it. If web evidence is missing, unclear, or only shows an office/location
page, reject it.

List in "sources" every page you actually opened. Real URLs only — if you did
not open it, leave it out.

Writing "reason" — this string is shown directly to a business user:
- One or two plain sentences about the COMPANY and the SITE.
- Say what the evidence shows, e.g. "Runs a 200,000 sq ft distribution center
  here, per their locations page."
- Never mention this task, the candidate data above, the place type or search
  query you were given, scoring, or that you are an AI evaluating anything.
- Do not start with "Accept" or "Reject".

Return JSON only.`
}

export async function checkRelevance(candidate) {
  try {
    const { data, citations } = await researchJson(prompt(candidate), { schema: SCHEMA })
    const sources = cleanSources(data?.sources)
    return {
      isRelevant: Boolean(data?.is_relevant),
      siteType: String(data?.site_type || ''),
      reason: String(data?.reason || 'Marked not relevant.'),
      // citations is the annotation path, which a schema empties; sources is
      // the in-band one. Prefer whichever actually has something.
      citations: sources.length ? sources : citations,
    }
  } catch {
    return {
      isRelevant: false,
      siteType: '',
      reason: 'Relevance check failed after retries.',
      citations: [],
    }
  }
}

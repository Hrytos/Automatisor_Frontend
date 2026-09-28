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
  required: ['is_relevant', 'site_type', 'serves', 'goods', 'reason', 'sources', 'facility_types'],
  properties: {
    is_relevant: { type: 'boolean' },
    site_type: { type: 'string' },
    serves: {
      type: 'string',
      description: 'Who receives what leaves this site.',
      enum: ['businesses', 'consumers', 'both', 'unknown'],
    },
    goods: {
      type: 'string',
      description: 'What is handled here, in a few words. "" when not established.',
    },
    reason: { type: 'string' },
    sources: {
      type: 'array',
      description: 'Every page you actually opened to reach this verdict.',
      items: { type: 'string' },
    },
    facility_types: {
      type: 'array',
      description: 'Every tag that fits this site, from the fixed list.',
      items: {
        type: 'string',
        enum: [
          'warehouse',
          'distribution_center',
          'fulfillment_center',
          'cold_storage',
          'cross_dock',
          'third_party_logistics',
        ],
      },
    },
  },
}

/** The tags the UI can filter on. Kept here so the guard matches the schema. */
export const FACILITY_TYPES = new Set([
  'warehouse',
  'distribution_center',
  'fulfillment_center',
  'cold_storage',
  'cross_dock',
  'third_party_logistics',
])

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

While you search, establish two things about the site and put them in "serves"
and "goods". They decide the tags, so look for them rather than guessing:

- "serves" — who receives what leaves here.
  "businesses" when it ships in bulk to stores, branches, dealers, wholesalers
  or other companies. "consumers" when it picks individual orders for the people
  who ordered them — e-commerce, direct-to-consumer, subscription boxes. "both"
  when the evidence shows each. "unknown" when nothing says.
- "goods" — what is handled, in a few words: "frozen food", "apparel",
  "auto parts", "consumer electronics", "building materials". Use "" when the
  evidence does not say. Do not guess from the company name alone.

Do not rely only on the place type/query above. If web evidence says the company
mainly provides services or consulting rather than operating a warehouse,
reject it. If web evidence is missing, unclear, or only shows an office/location
page, reject it.

Tag the site in "facility_types" using ONLY these values. Judge each tag on the
OPERATION the evidence describes, not on the words in the company's name, and
apply a tag whenever the evidence names that operation — if a source calls the
place a distribution facility, it gets "distribution_center".

- "warehouse" — goods are STORED here for a period: racking, pallet positions,
  bulk or overflow space. A site where freight only passes through in hours is
  not a warehouse, however big the building.
- "distribution_center" — stock is shipped ONWARD in bulk to stores, branches,
  dealers or other businesses.
- "fulfillment_center" — individual orders are picked and packed for the END
  CUSTOMER who ordered them: e-commerce, direct-to-consumer, parcels to
  shoppers, consumer returns processing. Business-to-business pick-and-pack is
  NOT this, even when the company calls it "fulfilment" — that is
  "distribution_center". If the orders leaving here go to another company
  rather than to a shopper, it is not a fulfilment centre.
- "cold_storage" — refrigerated, chilled or frozen space. Apply it ONLY when
  the reason names one of: a cooler, a freezer, refrigerated or chilled or
  frozen space, cold chain, or a product that must be kept cold, AT THIS
  ADDRESS. "Temperature-controlled" is NOT one of them: warehouses control
  temperature for chocolate, electronics and pharmaceuticals at room
  temperature every day. If the only phrase you have is "temperature-
  controlled", do NOT tag cold_storage. A cold-chain operator with freezers in
  other cities does not make this site cold storage — if the page for THIS
  building says dry or ambient, it is not cold storage.
  Nor does the PRODUCT imply it. Food, drink, produce brands and grocery names
  are stored ambient every day — canned goods, packaged foods, dry groceries,
  beer, pet food. "goods" saying food is not evidence of refrigeration; only
  the words above are.
- "cross_dock" — freight is unloaded and reloaded with little or no storage:
  cross-docking, transloading, sortation and sorting centres, package sorting,
  parcel hubs, consolidation and deconsolidation, transhipment. A sortation
  centre is always a cross-dock.
- "third_party_logistics" — the operator handles ANOTHER company's goods for
  them: 3PL, contract logistics, public or bonded warehousing, multi-client,
  customer inventory, named clients. This is about who the site is run FOR, not
  what happens inside, so it sits alongside the others — a 3PL cold-storage
  site is ["cold_storage", "third_party_logistics"]. A company storing and
  shipping its OWN product never gets this tag, whatever its size.

Every tag describes THIS BUILDING, never the company behind it. A company with
cold stores elsewhere does not make this site cold storage; a company that runs
fulfilment somewhere does not make this site a fulfilment centre. Ask of each
tag: does the evidence say THIS address does that? If it only says the company
does it, leave the tag off. A network page listing many sites is evidence about
the network, not about this one.

Tag LAST, from the "reason" you have just written together with "serves" and
"goods".

"serves" settles who the goods end up with, but a tag also needs the site to DO
the work. Only when the reason shows this site storing, picking, packing or
shipping the orders does "serves" decide the pair:
  businesses -> "distribution_center"
  consumers  -> "fulfillment_center"
  both       -> both
  unknown    -> neither
A site that only moves freight along — a sortation centre, a parcel hub, a
transload — gets "cross_dock" and NEITHER of that pair, however its parcels
finally end up. Sorting someone else's packed boxes is not fulfilment.
When "serves" says both and the site does the work, BOTH tags must appear; do
not pick one. Read it back and apply every
tag its words support, and no others — if the reason does not mention picking
individual orders, there is no "fulfillment_center"; if it does say the site is
a distribution facility, there IS a "distribution_center". The tags and the
reason are shown together, so they must never disagree.
Do not add a tag because it usually goes with another one — a distribution
centre is not automatically a fulfilment centre. When all the reason tells you
is that goods are stored there, ["warehouse"] alone is the honest answer.

List in "sources" every page you actually opened. Real URLs only — if you did
not open it, leave it out.

A site nobody occupies is not a site to recommend. When the evidence shows the
operator has GONE — a contract or lease ended, the tenant moved out, the space
is listed as available or for lease, the building is vacant — mark it not
relevant. Do not return it with an explanation of who used to be there.

Writing "reason" — this string is shown directly to a business user:
- One or two plain sentences about the COMPANY and the SITE, in the present.
- Say what the evidence shows, e.g. "Runs a 200,000 sq ft distribution center
  here, per their locations page."
- Describe the operation, never the paperwork. No lease or contract history, no
  "X did not renew", no "space is available", no tenant that came before. If
  that is the only story you can tell about the site, it is not relevant and
  the answer is no.
- Never mention this task, the candidate data above, the place type or search
  query you were given, scoring, or that you are an AI evaluating anything.
- Do not start with "Accept" or "Reject".

Return JSON only.`
}

export async function checkRelevance(candidate) {
  try {
    const { data, citations } = await researchJson(prompt(candidate), { schema: SCHEMA })
    const sources = cleanSources(data?.sources)
    const facilityTypes = Array.isArray(data?.facility_types)
      ? [...new Set(data.facility_types.filter((t) => FACILITY_TYPES.has(t)))]
      : []
    return {
      isRelevant: Boolean(data?.is_relevant),
      siteType: String(data?.site_type || ''),
      serves: String(data?.serves || 'unknown'),
      goods: String(data?.goods || ''),
      // Never leave a site untagged — an empty filter facet hides it entirely.
      facilityTypes: facilityTypes.length ? facilityTypes : ['warehouse'],
      reason: String(data?.reason || 'Marked not relevant.'),
      // citations is the annotation path, which a schema empties; sources is
      // the in-band one. Prefer whichever actually has something.
      citations: sources.length ? sources : citations,
    }
  } catch {
    return {
      isRelevant: false,
      siteType: '',
      serves: 'unknown',
      goods: '',
      facilityTypes: [],
      reason: 'Relevance check failed after retries.',
      citations: [],
    }
  }
}

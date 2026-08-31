import { readPrompt } from './env.js'
import { completeJson } from './openai.js'
import { renderAccount } from './corpus.js'

const RANK_TEMPLATE = readPrompt('rank.md')

export const CONCURRENCY = Number(process.env.OPTIONA_CONCURRENCY || 4)

/**
 * Sites per ranking call.
 *
 * Asked for 30 sites in one reply the model returns 29 — it finishes cleanly, `finish_reason` is
 * "stop", nothing is truncated, it just loses one somewhere in a long list. Measured across 18
 * runs it dropped at least one site in a third of them, and 9 of the 11 losses were the 30-site
 * account. Splitting the list fixed that.
 *
 * Every chunk carries the whole account block again — each call has to judge its sites with the
 * company context behind them — so the account text is duplicated once per chunk. That is the
 * price of splitting, and it is why the chunk is as large as completeness allows rather than as
 * small as possible.
 */
export const CHUNK_SIZE = Number(process.env.ICP_CHUNK_SIZE || 15)

/**
 * Sort key that keeps neighbours together: state, then city, then street name with the house
 * number stripped.
 *
 * Chunking in arbitrary order put 151 and 251 Allen Distribution Dr — the same Mechanicsburg
 * campus, quoting the same 582,138 sq ft figure — into different calls, and they came back
 * Medium and Low. Splitting an account is only safe if the sites most likely to be compared
 * against each other stay in the same call.
 */
function localityKey(site) {
  const parts = String(site.address || '')
    .toLowerCase()
    .split(',')
    .map((part) => part.trim())
  const street = parts[0] || ''
  const city = parts[1] || ''
  const state = (parts[2] || '').replace(/\s*\d{5}(-\d{4})?\s*$/, '').trim()
  // Drop the house number, then a leading compass prefix: "1 S Shearer Dr" and "1700 Shearer Dr"
  // are the same street and belong in the same call.
  const streetName = street
    .replace(/^\d+\s*/, '')
    .replace(/^(n|s|e|w|ne|nw|se|sw)\.?\s+/, '')
  return `${state}|${city}|${streetName}|${street}`
}

/**
 * The model returns a score; the band is derived here, in one place.
 *
 * Overridable so the cut points can be tuned against a real distribution without a code change —
 * 0.8 and 0.4 are a starting guess, not a measurement.
 */
export const HIGH_AT = Number(process.env.ICP_HIGH_AT || 0.8)
export const MEDIUM_AT = Number(process.env.ICP_MEDIUM_AT || 0.4)

export function bandFor(score) {
  if (score >= HIGH_AT) return 'High'
  if (score >= MEDIUM_AT) return 'Medium'
  return 'Low'
}

/** A score we cannot read is not a zero — a missing answer is not "no evidence". */
export function readScore(raw) {
  // Number('') is 0, which would turn "the model said nothing" into "no evidence found".
  if (typeof raw === 'string' && !raw.trim()) return null
  const n = typeof raw === 'string' ? Number(raw) : raw
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1) return null
  // Snap to the 0.05 steps the prompt asks for, so 0.7999 and 0.8 cannot straddle a cut point.
  return Math.round(n * 20) / 20
}

function fill(template, values) {
  let out = template
  for (const [key, value] of Object.entries(values)) out = out.replaceAll(`{{${key}}}`, value)
  return out
}

/** Cap parallel calls — the app's Lambda proxy 503s under uncapped fan-out. */
async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length)
  let cursor = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor
      cursor += 1
      if (index >= items.length) return
      results[index] = await worker(items[index], index)
    }
  })
  await Promise.all(runners)
  return results
}

/** Match a returned entry back to a site by address, tolerating small differences. */
function matchSite(sites, label) {
  const wanted = String(label || '').toLowerCase().trim()
  if (!wanted) return null
  return (
    sites.find((s) => (s.address || '').toLowerCase().trim() === wanted) ||
    sites.find((s) => {
      const address = (s.address || '').toLowerCase()
      return address && (address.includes(wanted) || wanted.includes(address))
    }) ||
    null
  )
}

/**
 * A question mark in a finding means the model argued with itself instead of settling first.
 *
 * Measured across 6,832 evidence fields from every run on disk: 7 hits, all of them the same
 * address — 1100 Mill Rd, misreading its 187,342 sq ft against a 100,000 threshold and correcting
 * itself mid-sentence. Seven runs out of seven, never once right on the first pass. No false
 * positives: a 150-word finding has no legitimate use for an interrogative.
 *
 * The score returned alongside is the one written before the correction, so it cannot be trusted —
 * the run that produced "is below the threshold? No: 187,342 is above" scored it 0.75 Medium while
 * its own text concluded both required elements were established.
 */
export function isSelfArguing(evidence) {
  return /\?/.test(String(evidence || ''))
}

/** One score, one justification. The band follows from the score, never alongside it. */
function toRow(entry, site) {
  const evidence = String(entry?.evidence || '').trim()
  // Not a scoring judgement — the answer is unusable, so it goes back through the retry ladder.
  if (isSelfArguing(evidence)) {
    console.warn(`[rank] ${site.address}: evidence argues with itself — asking again`)
    return null
  }
  const score = readScore(entry?.score)
  if (score == null) return null
  return {
    siteId: site.siteId,
    accountName: site.accountName,
    address: site.address,
    score,
    confidence: bandFor(score),
    evidence,
  }
}

/**
 * Every site is supposed to end up with a score. This is the state that says one did not — an
 * error to investigate, not a normal outcome.
 */
function unranked(site, reason) {
  return {
    siteId: site.siteId,
    accountName: site.accountName,
    address: site.address,
    score: null,
    confidence: 'Unranked',
    evidence: reason,
    unranked: true,
  }
}

/**
 * Rank one batch of an account's sites.
 *
 * The account block is sent alongside the sites it belongs to, so every site is judged with its
 * company context and against its siblings — that is where per-site ranking did its worst: two
 * addresses on the same street, same account, same account sentence, landing in different bands
 * because two blind calls read the same rule differently.
 *
 * A batch is at most CHUNK_SIZE sites. Small accounts are still one call.
 */
async function rankOnce(account, sites, resolved) {
  const prompt = fill(RANK_TEMPLATE, {
    CRITERIA: resolved,
    ACCOUNT_NAME: account.name,
    SITE_COUNT: String(sites.length),
    ACCOUNT: renderAccount({ ...account, sites }),
  })

  let entries
  try {
    const raw = await completeJson(prompt)
    entries = Array.isArray(raw?.sites) ? raw.sites : []
  } catch (err) {
    console.error(`[rank] ${account.name}: ${err.message}`)
    return { failed: err.message, rows: [], missing: sites }
  }

  const seen = new Set()
  const rows = []
  for (const entry of entries) {
    const site = matchSite(sites, entry?.site)
    if (!site || seen.has(site.siteId)) continue
    const row = toRow(entry, site)
    // No usable score is the same as no answer: leave it missing so it is asked again.
    if (!row) continue
    seen.add(site.siteId)
    rows.push(row)
  }

  return { failed: null, rows, missing: sites.filter((site) => !seen.has(site.siteId)) }
}

/**
 * Every site must come back with a score. This is the ladder that makes that true.
 *
 * Asked for 15 sites the model sometimes returns 14 — cleanly, `finish_reason` "stop", nothing
 * truncated. It just loses one in a long list: a third of runs at 30 sites per call, about one in
 * five at 15. Shrinking the chunk reduces it and never removes it.
 *
 *   1. the normal batch
 *   2. one call naming only the addresses that came back missing
 *   3. a call per remaining site, alone — a single-site reply is very hard to skip
 *
 * Only if a site is skipped even when asked on its own does it end up unranked, and that is a
 * defect worth investigating rather than a normal outcome.
 */
const GROUP_RETRIES = 1

async function rankChunk(account, sites, resolved) {
  const rows = []
  let outstanding = sites

  for (let attempt = 0; attempt <= GROUP_RETRIES; attempt += 1) {
    const result = await rankOnce(account, outstanding, resolved)
    if (result.failed) {
      // An API failure is infrastructure, not judgement. Retrying the question will not help.
      return [...rows, ...outstanding.map((site) => unranked(site, `The call for ${account.name} failed: ${result.failed}`))]
    }
    rows.push(...result.rows)
    outstanding = result.missing
    if (!outstanding.length) return rows
    if (attempt < GROUP_RETRIES) {
      console.warn(
        `[rank] ${account.name}: ${outstanding.length} site(s) missing from a ${sites.length}-site reply — asking again`,
      )
    }
  }

  // Still missing after the group re-ask: ask for each one on its own.
  console.warn(`[rank] ${account.name}: asking for ${outstanding.length} site(s) individually`)
  const solo = await mapWithConcurrency(outstanding, CONCURRENCY, async (site) => {
    const result = await rankOnce(account, [site], resolved)
    if (result.failed) {
      return unranked(site, `The call for ${account.name} failed: ${result.failed}`)
    }
    if (result.rows.length) return result.rows[0]
    console.error(`[rank] ${account.name}: ${site.address} gave no usable answer even when asked alone`)
    return unranked(site, 'No usable answer, even when this site was the only one asked about.')
  })

  return [...rows, ...solo]
}

/** Sites on the same street in the same town, which is where sibling comparisons happen. */
function localityGroups(sites) {
  const groups = new Map()
  for (const site of sites) {
    const key = localityKey(site).split('|').slice(0, 3).join('|')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(site)
  }
  // Biggest groups placed first so they claim a whole chunk before the singletons fill the gaps.
  return [...groups.values()].sort((a, b) => b.length - a.length)
}

/**
 * Work units: one per account, or several when an account has more sites than a call handles.
 *
 * Chunks are packed a locality at a time rather than sliced off a sorted list, so the six Allen
 * Rd addresses in Carlisle are judged together instead of being cut across two calls by an
 * arbitrary boundary. A locality larger than a chunk is the only thing that still gets split.
 */
export function batches(accounts) {
  const out = []
  for (const account of accounts) {
    if (account.sites.length <= CHUNK_SIZE) {
      out.push({ account, sites: account.sites })
      continue
    }

    let current = []
    const flush = () => {
      if (current.length) out.push({ account, sites: current })
      current = []
    }

    for (const group of localityGroups(account.sites)) {
      for (let i = 0; i < group.length; i += CHUNK_SIZE) {
        const slice = group.slice(i, i + CHUNK_SIZE)
        if (current.length && current.length + slice.length > CHUNK_SIZE) flush()
        current.push(...slice)
        if (current.length >= CHUNK_SIZE) flush()
      }
    }
    flush()
  }
  return out.sort((a, b) => b.sites.length - a.sites.length)
}

/** Rank every batch, largest first so the longest call starts earliest. */
export async function rankByAccount({ resolved, data, onProgress = () => {} }) {
  const units = batches(data.accounts)

  let done = 0
  const perBatch = await mapWithConcurrency(units, CONCURRENCY, async (unit) => {
    const rows = await rankChunk(unit.account, unit.sites, resolved)
    done += 1
    onProgress({ done, total: units.length, account: unit.account.name, sites: unit.sites.length })
    return rows
  })

  const results = perBatch.flat()
  // Highest score first; anything without one sits at the bottom, since it has no place on the
  // scale rather than a low place on it.
  results.sort((a, b) => {
    if (a.score == null && b.score == null) return 0
    if (a.score == null) return 1
    if (b.score == null) return -1
    return b.score - a.score || b.evidence.length - a.evidence.length
  })

  return { results, missing: results.filter((r) => r.unranked).length }
}

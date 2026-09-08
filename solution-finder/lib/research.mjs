/**
 * One vendor → offerings, using the research agent.
 *
 * Shared by the CLI (step1-agent.mjs) and the UI server, so both produce
 * identical output and there is only one place to change the contract.
 */

import { mapWithConcurrency } from './concurrency.mjs'
import { fetchText, hostOf } from './http.mjs'
import { htmlToText } from './html.mjs'
import { MODEL, cleanOfferingText, fillPrompt, readPrompt, researchJson } from './agent.mjs'
import { logEvent, withSpan } from './observability.mjs'

/** Kept modest: every run re-checks every URL, so this is the politeness knob. */
const CITATION_CHECK_CONCURRENCY = 4

export const OFFERINGS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['note', 'sources', 'offerings'],
  properties: {
    note: { type: 'string' },
    sources: { type: 'array', items: { type: 'string' } },
    offerings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'description', 'source_url', 'kind', 'confidence', 'why', 'citations', 'proof_points'],
        properties: {
          name: { type: 'string' },
          description: { type: 'string' },
          source_url: { type: 'string' },
          // Never displayed. Kept because making the model commit to what a thing IS
          // appears to help it fold platform modules into the platform rather than
          // returning them as separate offerings — dropping it regressed that twice.
          kind: { type: 'string', enum: ['product', 'software', 'service'] },
          confidence: { type: 'string', enum: ['High', 'Medium', 'Low'] },
          why: { type: 'string' },
          citations: { type: 'array', items: { type: 'string' } },
          proof_points: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['customer', 'result', 'url'],
              properties: {
                customer: { type: 'string' },
                result: { type: 'string' },
                url: { type: 'string' },
              },
            },
          },
        },
      },
    },
  },
}

/** Tracking and redirect junk that shows up on cited URLs but is not part of the page. */
const JUNK_PARAMS = /^(utm_|hs|mc_|pk_|_hs|ref$|source$|redirect_from$|fbclid$|gclid$|msclkid$|igshid$|yclid$|cmpid$|campaign$)/i

/**
 * Two ways a cited URL arrives broken.
 *
 * Tracking cruft: the agent returned `…/locus-origin-collaborative-robot?redirect_from=es`
 * from a language redirect — the route someone took, not the page. Only known tracking
 * keys are dropped; a query carrying real identity (`?p=123`) is left alone.
 *
 * Invisible characters: a zero-width space inside a Swisslog case-study link turned a
 * working PDF into a 404, and the URL looked identical to the real one everywhere it
 * was printed. Percent-encoded forms are stripped too, since URLs arrive encoded.
 */
const INVISIBLE_CHARS = /[​-‍⁠﻿­᠎]/g
const INVISIBLE_ENCODED = /%E2%80%8[BCD]|%E2%81%A0|%EF%BB%BF|%C2%AD/gi

export function tidyUrl(input) {
  const raw = String(input || '')
    .replace(INVISIBLE_CHARS, '')
    .replace(INVISIBLE_ENCODED, '')
    .trim()
  if (!/^https?:\/\//i.test(raw)) return ''
  try {
    const url = new URL(raw)
    url.hash = ''
    for (const key of [...url.searchParams.keys()]) {
      if (JUNK_PARAMS.test(key)) url.searchParams.delete(key)
    }
    return url.toString()
  } catch {
    return ''
  }
}

export function normalizeUrls(values) {
  const out = []
  for (const value of values || []) {
    const tidied = tidyUrl(value)
    if (tidied && !out.includes(tidied)) out.push(tidied)
  }
  return out
}

/**
 * Bot-protection interstitials are the trap here: Cloudflare's "Just a moment…"
 * page is often served with HTTP 200, so a plain status check marks a page we
 * never actually read as verified. Anything that looks like a challenge or an
 * empty shell is reported as `blocked` — unknown, not confirmed.
 */
const CHALLENGE_MARKERS = /just a moment|enable javascript|checking your browser|attention required|access denied|are you a robot|captcha|cf-browser-verification|ddos protection/i

/** Below this much visible text, a page told us nothing even if it returned 200. */
const EMPTY_SHELL_CHARS = 250

function classifyPage(res) {
  if (!res.ok) {
    const blocked = res.status === 403 || res.status === 429 || res.status === 503
    return { state: blocked ? 'blocked' : 'dead', status: res.status || 0 }
  }
  const text = htmlToText(res.text)
  if (CHALLENGE_MARKERS.test(text) && text.length < 2000) {
    return { state: 'blocked', status: res.status }
  }
  if (text.length < EMPTY_SHELL_CHARS) {
    return { state: 'blocked', status: res.status }
  }
  return { state: 'ok', status: res.status, chars: text.length }
}

/**
 * A cited URL that 404s is worse than no citation: it reads as verified when it is
 * not, so every URL is fetched once per run and classified ok / blocked / dead.
 *
 * Deliberately uncached: results are checked fresh on every run so each run shows
 * exactly what it found, rather than inheriting an earlier run's verdicts. The cost
 * is repeated requests to the same pages, so keep concurrency modest — hammering one
 * vendor is what trips a WAF.
 */
export async function verifyUrls(urls) {
  const checked = await mapWithConcurrency(urls, CITATION_CHECK_CONCURRENCY, async (url) => {
    const res = await fetchText(url, { timeoutMs: 15000 })
    const verdict = classifyPage(res)
    return { url, ok: verdict.state === 'ok', state: verdict.state, status: verdict.status }
  })
  return new Map(checked.map((row) => [row.url, row]))
}

/**
 * The schema guarantees shape, not truth: a URL that 404s is perfectly valid JSON.
 * So citations are checked against the live web, and when an offering has none that
 * resolve the model is asked again with the specific failures quoted back at it.
 * This is the validate-and-retry idea from Instructor, with the validator doing
 * real network verification rather than type checking.
 */
function repairInstruction(problems) {
  return [
    '',
    '## CORRECTION REQUIRED',
    '',
    'A previous attempt at this task returned citations that could not be opened.',
    'The following were checked and failed:',
    '',
    ...problems.map((line) => `- ${line}`),
    '',
    'Redo the research. Open the pages before citing them, and cite only URLs that',
    'actually loaded for you in this attempt. If you cannot open a working page for an',
    'offering, leave that offering out entirely rather than citing a URL that fails.',
  ].join('\n')
}

export async function researchVendorWithAgent(vendor, { onProgress = () => {}, repair = true } = {}) {
  const domain = hostOf(vendor.domain || vendor.url || vendor)
  const startedAt = Date.now()
  const report = (phase, detail) => onProgress({ domain, phase, detail })

  const basePrompt = fillPrompt(readPrompt('find-offerings.md'), {
    VENDOR_NAME: vendor.name || domain,
    VENDOR_DOMAIN: domain,
  })

  report('researching', 'searching and reading pages')
  let attempt = await withSpan('research {domain}', { domain, vendor: vendor.name || '' }, () =>
    runAttempt(basePrompt, report, 'initial'),
  )
  const attempts = [attempt]

  if (repair && attempt.problems.length) {
    report('repairing', `${attempt.problems.length} citation problem(s)`)
    const retry = await runAttempt(`${basePrompt}\n${repairInstruction(attempt.problems)}`, report, 'citation repair')
    attempts.push(retry)
    // Keep the retry only when it genuinely did better on citations.
    if (retry.offerings.length && retry.problems.length < attempt.problems.length) {
      attempt = { ...retry, repaired: true }
    }
  }

  const { data, offerings, sources, searches, problems } = attempt
  const warnings = []
  const dead = sources.filter((row) => row.state === 'dead')
  const blocked = sources.filter((row) => row.state === 'blocked')
  if (dead.length) warnings.push(`${dead.length} cited URL(s) did not resolve`)
  if (blocked.length) warnings.push(`${blocked.length} cited URL(s) are behind bot protection — content unconfirmed`)
  if (problems.length) warnings.push(`${problems.length} offering(s) still lack a working citation`)
  if (attempt.repaired) warnings.push('citations were repaired on a second pass')

  return {
    domain,
    vendor: vendor.name || '',
    mode: 'agent',
    offerings,
    sources,
    stats: {
      searches,
      returned: offerings.length,
      citations: sources.length,
      citationsOk: sources.filter((row) => row.ok).length,
      citationsBlocked: blocked.length,
      citationsDead: dead.length,
      proofPoints: offerings.reduce((sum, o) => sum + o.proof_points.length, 0),
      repaired: Boolean(attempt.repaired),
    },
    error: offerings.length ? null : cleanOfferingText(data?.note) || 'No offerings found',
    warnings,
    elapsedMs: Date.now() - startedAt,
    attempts,
  }
}

async function runAttempt(prompt, report, reason) {
  const { data, citations: annotated, searches, actions, usage } = await withSpan(
    'model call',
    { reason, model: MODEL, promptChars: prompt.length },
    () => researchJson(prompt, { schema: OFFERINGS_SCHEMA }),
  )

  for (const action of actions) {
    logEvent(action.kind === 'search' ? `search: ${action.value}` : `open: ${action.value}`, {
      kind: action.kind,
      value: action.value,
    })
  }

  const draft = (data?.offerings || []).map((offering) => ({
    ...offering,
    name: cleanOfferingText(offering.name),
    description: cleanOfferingText(offering.description),
    why: cleanOfferingText(offering.why),
    citations: normalizeUrls(offering.citations),
    proof_points: (offering.proof_points || []).map((point) => ({
      customer: cleanOfferingText(point.customer),
      result: cleanOfferingText(point.result),
      url: String(point.url || '').trim(),
    })),
  }))

  // Annotations are absent when structured output is used, so the model's own
  // citations are the record — which is exactly why they get checked.
  const allUrls = normalizeUrls([
    ...annotated,
    ...normalizeUrls(data?.sources),
    ...draft.flatMap((o) => [o.source_url, ...o.citations, ...o.proof_points.map((p) => p.url)]),
  ])

  report('verifying', `${allUrls.length} cited URL(s)`)
  const verdicts = await verifyUrls(allUrls)
  const asChecked = (urls) =>
    normalizeUrls(urls).map((url) => verdicts.get(url) || { url, ok: false, state: 'dead', status: 0 })

  const offerings = draft.map((offering) => ({
    ...offering,
    citations: asChecked([offering.source_url, ...offering.citations]),
    proof_points: offering.proof_points.map((point) => ({
      ...point,
      url_ok: verdicts.get(point.url)?.ok ?? false,
    })),
  }))

  const sources = asChecked(allUrls)
  const problems = offerings
    .filter((offering) => !offering.citations.some((cite) => cite.ok || cite.state === 'blocked'))
    .map((offering) => {
      const tried = offering.citations.map((c) => `${c.url} (HTTP ${c.status || 'no response'})`)
      return `"${offering.name}" has no citation that opens${tried.length ? ` — tried: ${tried.join(', ')}` : ''}`
    })

  return { data, offerings, sources, searches, problems, actions, usage, model: MODEL, reason }
}

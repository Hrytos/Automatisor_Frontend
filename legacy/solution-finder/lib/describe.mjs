/**
 * Step 2 — one chosen offering → a seller-facing description.
 *
 * Reads the offering out of 01-offerings.json, deep-researches that one product,
 * and writes 02-description.json. Citation verification is the same function
 * step 1 uses: every URL is fetched and classified ok / blocked / dead.
 */

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { hostOf } from './http.mjs'
import { MODEL, cleanOfferingText, fillPrompt, readPrompt, researchJson } from './agent.mjs'
import { logEvent, withSpan } from './observability.mjs'
import { normalizeUrls, verifyUrls } from './research.mjs'

export const DESCRIPTION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['note', 'name', 'description', 'source_url', 'citations', 'proof_points', 'sources'],
  properties: {
    note: { type: 'string' },
    name: { type: 'string' },
    description: { type: 'string' },
    source_url: { type: 'string' },
    citations: { type: 'array', items: { type: 'string' } },
    sources: { type: 'array', items: { type: 'string' } },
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
}

export function step1Path(outputDir, domain) {
  return resolve(outputDir, hostOf(domain), '01-offerings.json')
}

export function step2Path(outputDir, domain) {
  return resolve(outputDir, hostOf(domain), '02-description.json')
}

export function loadStep1(outputDir, domain) {
  const path = step1Path(outputDir, domain)
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

export function loadStep2(outputDir, domain) {
  const path = step2Path(outputDir, domain)
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

/**
 * Exact name first, then a single unambiguous substring match.
 * Multiple partial hits return null so the caller can list the options.
 */
export function findOffering(offerings, name) {
  const wanted = String(name || '').trim().toLowerCase()
  const list = offerings || []
  if (!wanted || !list.length) return { offering: null, matches: [] }

  const exact = list.find((row) => String(row.name || '').trim().toLowerCase() === wanted)
  if (exact) return { offering: exact, matches: [exact] }

  const matches = list.filter((row) => {
    const have = String(row.name || '').trim().toLowerCase()
    return have.includes(wanted) || wanted.includes(have)
  })
  return { offering: matches.length === 1 ? matches[0] : null, matches }
}

function citationLines(citations) {
  const urls = (citations || [])
    .map((row) => (typeof row === 'string' ? row : row?.url))
    .map((url) => String(url || '').trim())
    .filter(Boolean)
  return urls.length ? urls.map((url) => `- ${url}`).join('\n') : '(none recorded in the first pass)'
}

function siblingLines(siblings, chosenName) {
  const chosen = String(chosenName || '').trim().toLowerCase()
  const names = [...new Set((siblings || []).map((name) => String(name || '').trim()).filter(Boolean))]
    .filter((name) => name.toLowerCase() !== chosen)
  return names.length ? names.map((name) => `- ${name}`).join('\n') : '(none recorded)'
}

function proofLines(points) {
  if (!points?.length) return '(none found in the first pass)'
  return points
    .map((point) => {
      const customer = String(point.customer || '').trim() || 'Unknown customer'
      const result = String(point.result || '').trim() || 'no result recorded'
      const url = String(point.url || '').trim()
      return `- ${customer}: ${result}${url ? ` (${url})` : ''}`
    })
    .join('\n')
}

function cleanDescription(value) {
  return cleanOfferingText(value)
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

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
    'Redo the research for this one offering. Open the pages before citing them,',
    'and cite only URLs that actually loaded for you in this attempt. If a number',
    'or customer cannot be cited from a page you opened, drop that claim. Do not',
    'invent a replacement URL.',
  ].join('\n')
}

export async function describeOfferingWithAgent(
  { vendor = '', domain, offering, siblings = [] },
  { onProgress = () => {}, repair = true } = {},
) {
  const host = hostOf(domain || offering.source_url || vendor)
  const startedAt = Date.now()
  const report = (phase, detail) => onProgress({ domain: host, phase, detail })

  const basePrompt = fillPrompt(readPrompt('describe-offering.md'), {
    VENDOR_NAME: vendor || host,
    VENDOR_DOMAIN: host,
    OFFERING_NAME: offering.name || '',
    SOURCE_URL: offering.source_url || '',
    SHORT_DESCRIPTION: String(offering.description || '').trim() || '(none)',
    EXISTING_CITATIONS: citationLines(offering.citations),
    EXISTING_PROOF_POINTS: proofLines(offering.proof_points),
    SIBLING_OFFERINGS: siblingLines(siblings, offering.name),
  })

  report('researching', `deepening ${offering.name}`)
  let attempt = await withSpan('describe {name}', { domain: host, offering: offering.name || '' }, () =>
    runAttempt(basePrompt, report, 'initial'),
  )
  const attempts = [attempt]

  if (repair && attempt.problems.length) {
    report('repairing', `${attempt.problems.length} citation problem(s)`)
    const retry = await runAttempt(`${basePrompt}\n${repairInstruction(attempt.problems)}`, report, 'citation repair')
    attempts.push(retry)
    if (retry.description && retry.problems.length < attempt.problems.length) {
      attempt = { ...retry, repaired: true }
    }
  }

  const { data, name, description, source_url, citations, proof_points, sources, searches, problems } = attempt
  const warnings = []
  const dead = sources.filter((row) => row.state === 'dead')
  const blocked = sources.filter((row) => row.state === 'blocked')
  if (dead.length) warnings.push(`${dead.length} cited URL(s) did not resolve`)
  if (blocked.length) warnings.push(`${blocked.length} cited URL(s) are behind bot protection — content unconfirmed`)
  if (problems.length) warnings.push(problems.join(' · '))
  if (attempt.repaired) warnings.push('citations were repaired on a second pass')

  return {
    domain: host,
    vendor: vendor || '',
    mode: 'agent',
    step: 2,
    name,
    description,
    source_url,
    seed: {
      name: offering.name || '',
      description: offering.description || '',
      source_url: offering.source_url || '',
    },
    citations,
    proof_points,
    sources,
    stats: {
      searches,
      citations: sources.length,
      citationsOk: sources.filter((row) => row.ok).length,
      citationsBlocked: blocked.length,
      citationsDead: dead.length,
      proofPoints: proof_points.length,
      repaired: Boolean(attempt.repaired),
    },
    error: description ? null : cleanOfferingText(data?.note) || 'No description returned',
    note: cleanOfferingText(data?.note),
    warnings,
    elapsedMs: Date.now() - startedAt,
    attempts,
  }
}

export function renderDescriptionMarkdown(result) {
  const lines = [`# ${result.name || 'Offering'}`, '', result.description || '', '']
  if (result.proof_points?.length) {
    lines.push('## Proof points', '')
    for (const point of result.proof_points) {
      lines.push(`- **${point.customer}** — ${point.result}  <${point.url}>${point.url_ok ? '' : '  unreachable'}`)
    }
    lines.push('')
  }
  const cites = (result.citations || []).filter((cite) => cite.ok)
  if (cites.length) {
    lines.push('## Citations', '')
    for (const cite of cites) lines.push(`- ${cite.url}`)
    lines.push('')
  }
  return lines.join('\n')
}

async function runAttempt(prompt, report, reason) {
  const { data, citations: annotated, searches, actions, usage } = await withSpan(
    'model call',
    { reason, model: MODEL, promptChars: prompt.length },
    () => researchJson(prompt, { schema: DESCRIPTION_SCHEMA }),
  )

  for (const action of actions) {
    logEvent(action.kind === 'search' ? `search: ${action.value}` : `open: ${action.value}`, {
      kind: action.kind,
      value: action.value,
    })
  }

  const name = cleanOfferingText(data?.name)
  const description = cleanDescription(data?.description)
  const source_url = String(data?.source_url || '').trim()
  const proof_points = (data?.proof_points || []).map((point) => ({
    customer: cleanOfferingText(point.customer),
    result: cleanOfferingText(point.result),
    url: String(point.url || '').trim(),
  }))

  const allUrls = normalizeUrls([
    ...annotated,
    ...normalizeUrls(data?.sources),
    source_url,
    ...normalizeUrls(data?.citations),
    ...proof_points.map((point) => point.url),
  ])

  report('verifying', `${allUrls.length} cited URL(s)`)
  const verdicts = await verifyUrls(allUrls)
  const asChecked = (urls) =>
    normalizeUrls(urls).map((url) => verdicts.get(url) || { url, ok: false, state: 'dead', status: 0 })

  const citations = asChecked([source_url, ...normalizeUrls(data?.citations)])
  const sources = asChecked(allUrls)
  const checkedProof = proof_points.map((point) => ({
    ...point,
    url_ok: verdicts.get(point.url)?.ok ?? false,
  }))

  const problems = []
  if (!citations.some((cite) => cite.ok || cite.state === 'blocked')) {
    const tried = citations.map((cite) => `${cite.url} (HTTP ${cite.status || 'no response'})`)
    problems.push(
      `"${name || 'offering'}" has no citation that opens${tried.length ? ` — tried: ${tried.join(', ')}` : ''}`,
    )
  }

  return {
    data,
    name,
    description,
    source_url,
    citations,
    proof_points: checkedProof,
    sources,
    searches,
    problems,
    actions,
    usage,
    model: MODEL,
    reason,
  }
}

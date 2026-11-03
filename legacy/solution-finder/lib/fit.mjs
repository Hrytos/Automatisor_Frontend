/**
 * Step 3 — chosen offering → goodFit / badFit thresholds.
 *
 * Description is the step-1 offering card, unchanged. This step extracts
 * published good-fit lines and derives bad-fit lines from a stated hook.
 */

import { resolve } from 'node:path'
import { hostOf } from './http.mjs'
import { MODEL, cleanOfferingText, fillPrompt, readPrompt, researchJson } from './agent.mjs'
import { logEvent, withSpan } from './observability.mjs'
import { normalizeUrls, verifyUrls } from './research.mjs'
import { citationLines, loadJson, proofLines, siblingLines } from './catalogue.mjs'

const LINE_SOURCE = new Set(['published', 'derived'])

export const FIT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['note', 'name', 'goodFit', 'badFit', 'citations', 'sources'],
  properties: {
    note: { type: 'string' },
    name: { type: 'string' },
    goodFit: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['line', 'source', 'why', 'url'],
        properties: {
          line: { type: 'string' },
          source: { type: 'string', enum: ['published', 'derived'] },
          why: { type: 'string' },
          url: { type: 'string' },
        },
      },
    },
    badFit: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['line', 'source', 'why', 'url'],
        properties: {
          line: { type: 'string' },
          source: { type: 'string', enum: ['published', 'derived'] },
          why: { type: 'string' },
          url: { type: 'string' },
        },
      },
    },
    citations: { type: 'array', items: { type: 'string' } },
    sources: { type: 'array', items: { type: 'string' } },
  },
}

export function step3Path(outputDir, domain) {
  return resolve(outputDir, hostOf(domain), '03-fit.json')
}

export function loadStep3(outputDir, domain) {
  return loadJson(step3Path(outputDir, domain))
}

function cleanLine(value) {
  return cleanOfferingText(value)
    .replace(/\r\n/g, '\n')
    .replace(/\s+/g, ' ')
    .replace(/^[-•]\s*/, '')
    .trim()
}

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

function asText(rows) {
  return rows.map((row) => row.line).join('\n')
}

function repairInstruction(problems) {
  return [
    '',
    '## CORRECTION REQUIRED',
    '',
    'A previous attempt returned citations that could not be opened, or published',
    'lines with no working URL. The following were checked and failed:',
    '',
    ...problems.map((line) => `- ${line}`),
    '',
    'Redo the fit profile for this one offering. Cite only URLs that loaded.',
    'If a published line cannot be cited, drop it. Do not invent a URL.',
  ].join('\n')
}

export function renderFitMarkdown(result) {
  const lines = [`# ${result.name || 'Offering'} — fit profile`, '']
  if (result.description) {
    lines.push('## Description (offering card)', '', result.description, '')
  }
  lines.push('## Good fit', '')
  for (const row of result.goodFit || []) {
    lines.push(`- ${row.line}  _(${row.source})_`)
    if (row.why) lines.push(`  ${row.why}`)
  }
  if (!(result.goodFit || []).length) lines.push('_none_')
  lines.push('', '## Bad fit', '')
  for (const row of result.badFit || []) {
    lines.push(`- ${row.line}  _(${row.source})_`)
    if (row.why) lines.push(`  ${row.why}`)
  }
  if (!(result.badFit || []).length) lines.push('_none_')
  lines.push('')
  return `${lines.join('\n')}\n`
}

export async function fitOfferingWithAgent(
  { vendor = '', domain, offering, siblings = [] },
  { onProgress = () => {}, repair = true } = {},
) {
  const host = hostOf(domain || offering.source_url || vendor)
  const startedAt = Date.now()
  const report = (phase, detail) => onProgress({ domain: host, phase, detail })

  const basePrompt = fillPrompt(readPrompt('fit-profile.md'), {
    VENDOR_NAME: vendor || host,
    VENDOR_DOMAIN: host,
    OFFERING_NAME: offering.name || '',
    SOURCE_URL: offering.source_url || '',
    OFFERING_DESCRIPTION: String(offering.description || '').trim() || '(none)',
    EXISTING_CITATIONS: citationLines(offering.citations),
    EXISTING_PROOF_POINTS: proofLines(offering.proof_points),
    SIBLING_OFFERINGS: siblingLines(siblings, offering.name),
  })

  report('researching', `fit profile for ${offering.name}`)
  let attempt = await withSpan('fit {name}', { domain: host, offering: offering.name || '' }, () =>
    runAttempt(basePrompt, report, 'initial'),
  )
  const attempts = [attempt]

  if (repair && attempt.problems.length) {
    report('repairing', `${attempt.problems.length} citation problem(s)`)
    const retry = await runAttempt(`${basePrompt}\n${repairInstruction(attempt.problems)}`, report, 'citation repair')
    attempts.push(retry)
    if (retry.problems.length < attempt.problems.length) attempt = { ...retry, repaired: true }
  }

  const { data, name, goodFit, badFit, citations, sources, searches, problems } = attempt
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
    step: 3,
    name,
    description: String(offering.description || '').trim(),
    source_url: offering.source_url || '',
    goodFit,
    badFit,
    goodFitText: asText(goodFit),
    badFitText: asText(badFit),
    citations,
    sources,
    stats: {
      searches,
      citations: sources.length,
      citationsOk: sources.filter((row) => row.ok).length,
      citationsBlocked: blocked.length,
      citationsDead: dead.length,
      goodFit: goodFit.length,
      badFit: badFit.length,
      derived: [...goodFit, ...badFit].filter((row) => row.source === 'derived').length,
      repaired: Boolean(attempt.repaired),
    },
    error: goodFit.length || badFit.length ? null : cleanOfferingText(data?.note) || 'No fit lines returned',
    note: cleanOfferingText(data?.note),
    warnings,
    elapsedMs: Date.now() - startedAt,
    attempts,
  }
}

async function runAttempt(prompt, report, reason) {
  const { data, citations: annotated, searches, actions, usage } = await withSpan(
    'model call',
    { reason, model: MODEL, promptChars: prompt.length },
    () => researchJson(prompt, { schema: FIT_SCHEMA, maxSearches: 8 }),
  )

  for (const action of actions) {
    logEvent(action.kind === 'search' ? `search: ${action.value}` : `open: ${action.value}`, {
      kind: action.kind,
      value: action.value,
    })
  }

  const name = cleanOfferingText(data?.name)
  const goodFit = normalizeCriteria(data?.goodFit)
  const badFit = normalizeCriteria(data?.badFit)

  const allUrls = normalizeUrls([
    ...annotated,
    ...normalizeUrls(data?.sources),
    ...normalizeUrls(data?.citations),
    ...goodFit.map((row) => row.url),
    ...badFit.map((row) => row.url),
  ])

  report('verifying', `${allUrls.length} cited URL(s)`)
  const verdicts = await verifyUrls(allUrls)
  const asChecked = (urls) =>
    normalizeUrls(urls).map((url) => verdicts.get(url) || { url, ok: false, state: 'dead', status: 0 })

  const withVerdict = (rows) =>
    rows.map((row) => ({
      ...row,
      url_ok: row.url ? verdicts.get(row.url)?.ok ?? false : false,
      url_state: row.url ? verdicts.get(row.url)?.state || 'dead' : '',
    }))

  const checkedGood = withVerdict(goodFit)
  const checkedBad = withVerdict(badFit)
  const citations = asChecked(normalizeUrls([...(data?.citations || []), ...goodFit.map((row) => row.url), ...badFit.map((row) => row.url)]))
  const sources = asChecked(allUrls)

  const problems = []
  for (const row of checkedGood.filter((item) => item.source === 'published')) {
    if (!row.url || !(row.url_ok || row.url_state === 'blocked')) {
      problems.push(`published goodFit "${row.line}" has no citation that opens`)
    }
  }

  return {
    data,
    name,
    goodFit: checkedGood,
    badFit: checkedBad,
    citations,
    sources,
    searches,
    problems,
    actions,
    usage,
    model: MODEL,
    reason,
  }
}

/**
 * Step 5 — run recommended ICP criteria through the production Discover pipeline.
 *
 * Uses Chat Completions + src/prompts/icp/* (ambiguity → conflicts → synthesize → rank).
 * Corpus is the fixed onboarding test set in testCorpus.mjs.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { completeJson } from './chatCompletion.mjs'
import { mapWithConcurrency } from './concurrency.mjs'
import { DEFAULT_OPENAI_MODEL } from './model.mjs'
import { loadTestCorpus } from './testCorpus.mjs'
import { log, logError } from './log.mjs'

const PROMPT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../src/prompts/icp')

export const FREE_TEXT_OPTION = { label: 'Something else — type your own answer', freeText: true }
export const HIGH_AT = 0.8
export const MEDIUM_AT = 0.4
export const CHUNK_SIZE = 15
export const RANK_CONCURRENCY = 4

function readPrompt(name) {
  return readFileSync(resolve(PROMPT_DIR, name), 'utf8')
}

const ambiguityPrompt = readPrompt('ambiguity.md')
const conflictsPrompt = readPrompt('conflicts.md')
const synthesizePrompt = readPrompt('synthesize.md')
const rankPrompt = readPrompt('rank.md')

function fill(template, values) {
  let out = template
  for (const [key, value] of Object.entries(values)) out = out.replaceAll(`{{${key}}}`, value)
  return out
}

function renderBlock(unit, header, tag) {
  const lines = [header]
  for (const fact of unit.facts) lines.push(`  ${tag} | ${fact.section} | ${fact.label}: ${fact.text}`)
  return lines.join('\n')
}

function renderAccountBlock(account) {
  return renderBlock(account, `ACCOUNT-LEVEL RESEARCH: ${account.name}`, `[ACCOUNT ${account.name}]`)
}

function renderSiteBlock(site) {
  const label = site.address || site.siteId
  return renderBlock(site, `SITE-LEVEL RESEARCH: ${label}`, `[SITE ${label}]`)
}

function renderAccount(account) {
  return [renderAccountBlock(account), ...account.sites.map(renderSiteBlock)].join('\n\n')
}

function renderCorpus({ accounts }) {
  return accounts.map(renderAccount).join('\n\n')
}

function normalizeQuestions(raw) {
  return (Array.isArray(raw?.questions) ? raw.questions : [])
    .slice(0, 4)
    .map((question, index) => ({
      id: question.id || `q${index + 1}`,
      question: String(question.question || '').trim(),
      grounding: String(question.grounding || '').trim(),
      options: [
        ...(question.options || [])
          .slice(0, 4)
          .filter((option) => option?.label)
          .map((option) => ({ label: String(option.label).trim() })),
        { ...FREE_TEXT_OPTION },
      ],
    }))
    .filter((question) => question.question && question.options.length > 1)
}

export function renderClarifications(answers) {
  if (!answers?.length) return ''
  return answers.map((a) => `Q: ${a.question}\nA: ${a.answer}`).join('\n\n')
}

export function collectAnswers(questions, answerState) {
  return (questions || [])
    .map((question) => {
      const entry = answerState?.[question.id]
      if (!entry?.selected) return null
      const chosen = question.options.find((option) => option.label === entry.selected)
      const answer = chosen?.freeText ? String(entry.customText || '').trim() : entry.selected
      if (!answer) return null
      return { id: question.id, question: question.question, answer }
    })
    .filter(Boolean)
}

const SHARED_WORDS = new Set([
  'the', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'at', 'by', 'is', 'are', 'be', 'that',
  'this', 'it', 'with', 'as', 'from', 'only', 'any', 'all', 'both', 'when', 'which', 'must',
  'may', 'not', 'no', 'yes', 'but', 'its', 'can', 'does', 'each', 'even', 'has', 'have',
  'site', 'sites', 'answer', 'answers', 'qualify', 'qualifies', 'qualifying', 'qualified',
  'evidence', 'level', 'report', 'reports', 'account', 'criteria', 'criterion',
])

function distinctiveWords(text) {
  const words = String(text || '').toLowerCase().match(/[a-z0-9]+/g) || []
  return [...new Set(words)].filter((word) => word.length > 2 && !SHARED_WORDS.has(word))
}

function implicatedBy(answerText, explanation) {
  const words = distinctiveWords(answerText)
  if (words.length < 2) return true
  const haystack = ` ${String(explanation || '').toLowerCase()} `
  const hits = words.filter((word) => haystack.includes(word)).length
  return hits >= 2 && hits / words.length >= 0.4
}

function normalizeCollidingIndexes(raw, answerCount) {
  const nums = (Array.isArray(raw) ? raw : [])
    .map((n) => Number(n))
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= answerCount)
  return [...new Set(nums.map((n) => n - 1))].sort((a, b) => a - b)
}

function verifyColliding(claimedIndexes, answers, explanation) {
  const verified = (claimedIndexes || []).filter((index) =>
    implicatedBy(answers?.[index]?.answer, explanation),
  )
  return verified.length >= 2 ? verified : claimedIndexes || []
}

export function bandFor(score) {
  if (score >= HIGH_AT) return 'High'
  if (score >= MEDIUM_AT) return 'Medium'
  return 'Low'
}

function readScore(raw) {
  if (typeof raw === 'string' && !raw.trim()) return null
  const n = typeof raw === 'string' ? Number(raw) : raw
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1) return null
  return Math.round(n * 20) / 20
}

function isSelfArguing(evidence) {
  return /\?/.test(String(evidence || ''))
}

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

function toRankRow(entry, site) {
  const evidence = String(entry?.evidence || '').trim()
  if (isSelfArguing(evidence)) return null
  const score = readScore(entry?.score)
  if (score == null) return null
  return {
    siteId: site.siteId,
    accountId: site.accountId,
    accountName: site.accountName,
    address: site.address,
    score,
    fitment: bandFor(score),
    evidence,
  }
}

function unranked(site, reason) {
  return {
    siteId: site.siteId,
    accountId: site.accountId,
    accountName: site.accountName,
    address: site.address,
    score: null,
    fitment: 'Unranked',
    evidence: reason,
    unranked: true,
  }
}

function batches(accounts) {
  const out = []
  for (const account of accounts) {
    out.push({ account, sites: account.sites })
  }
  return out
}

async function rankOnce(account, sites, resolved) {
  const prompt = fill(rankPrompt, {
    CRITERIA: resolved,
    ACCOUNT_NAME: account.name,
    SITE_COUNT: String(sites.length),
    ACCOUNT: renderAccount({ ...account, sites }),
  })

  let entries
  try {
    const { data } = await completeJson(prompt)
    entries = Array.isArray(data?.sites) ? data.sites : []
  } catch (err) {
    return { failed: err.message, rows: [], missing: sites }
  }

  const seen = new Set()
  const rows = []
  for (const entry of entries) {
    const site = matchSite(sites, entry?.site)
    if (!site || seen.has(site.siteId)) continue
    const row = toRankRow(entry, site)
    if (!row) continue
    seen.add(site.siteId)
    rows.push(row)
  }
  return { failed: null, rows, missing: sites.filter((site) => !seen.has(site.siteId)) }
}

async function rankChunk(account, sites, resolved) {
  const rows = []
  let outstanding = sites

  for (let attempt = 0; attempt <= 1; attempt += 1) {
    const result = await rankOnce(account, outstanding, resolved)
    if (result.failed) {
      return [...rows, ...outstanding.map((site) => unranked(site, result.failed))]
    }
    rows.push(...result.rows)
    outstanding = result.missing
    if (!outstanding.length) return rows
  }

  const solo = await mapWithConcurrency(outstanding, RANK_CONCURRENCY, async (site) => {
    const result = await rankOnce(account, [site], resolved)
    if (result.failed) return unranked(site, result.failed)
    if (result.rows.length) return result.rows[0]
    return unranked(site, 'No usable answer, even when this site was the only one asked about.')
  })
  return [...rows, ...solo]
}

export async function findAmbiguity(criteria, data) {
  log('discover', `ambiguity — ${String(criteria || '').slice(0, 60)}…`)
  const { data: raw } = await completeJson(
    fill(ambiguityPrompt, {
      CRITERIA: String(criteria || '').trim(),
      CORPUS: renderCorpus(data),
      SITE_COUNT: String(data.sites.length),
      ACCOUNT_COUNT: String(data.accounts.length),
    }),
  )
  const questions = normalizeQuestions(raw)
  const out = {
    ambiguous: raw?.ambiguous === true && questions.length > 0,
    reading: String(raw?.reading || '').trim(),
    questions,
    sites: data.sites.length,
    accounts: data.accounts.length,
  }
  log('discover', `ambiguity done — ambiguous=${out.ambiguous} questions=${out.questions.length}`)
  return out
}

export async function findAnswerConflicts(criteria, answers) {
  if (!answers?.length) {
    return { conflict: false, why: '', collidingIndexes: [], questions: [] }
  }

  log('discover', `conflicts — ${answers.length} answer(s)`)
  const { data: raw } = await completeJson(
    fill(conflictsPrompt, {
      CRITERIA: String(criteria || '').trim(),
      QA: renderClarifications(answers),
    }),
  )
  const questions = normalizeQuestions(raw).slice(0, 1)
  const claimed = normalizeCollidingIndexes(raw?.colliding_answer_numbers, answers.length)
  const why = String(raw?.why || '').trim()
  const collidingIndexes = verifyColliding(claimed, answers, `${why} ${questions[0]?.grounding || ''}`)
  const conflict = raw?.conflict === true && questions.length > 0 && collidingIndexes.length >= 2
  const out = {
    conflict,
    why,
    collidingIndexes: conflict ? collidingIndexes : [],
    questions: conflict ? questions : [],
  }
  log('discover', `conflicts done — conflict=${out.conflict}`)
  return out
}

export function settleConflict(answers, settlementAnswers, collidingIndexes) {
  const drop = new Set(collidingIndexes || [])
  if (!drop.size || !settlementAnswers?.length) {
    return [...(answers || []), ...(settlementAnswers || [])]
  }
  const kept = (answers || []).filter((_, index) => !drop.has(index))
  const settled = settlementAnswers.map((answer) => ({ ...answer, settlement: true }))
  return [...kept, ...settled]
}

export async function synthesizeCriteria(criteria, answers) {
  const text = String(criteria || '').trim()
  if (!answers?.length) return { resolved: text, assumptions: [] }

  log('discover', 'synthesize — folding clarifications')
  const { data: raw } = await completeJson(
    fill(synthesizePrompt, { CRITERIA: text, QA: renderClarifications(answers) }),
  )
  return {
    resolved: String(raw?.resolved || '').trim() || text,
    assumptions: (Array.isArray(raw?.assumptions) ? raw.assumptions : [])
      .map((x) => String(x).trim())
      .filter(Boolean),
  }
}

export async function rankByAccount({ resolved, data, onProgress = () => {} }) {
  const units = batches(data.accounts)
  let done = 0
  const perBatch = await mapWithConcurrency(units, RANK_CONCURRENCY, async (unit) => {
    const rows = await rankChunk(unit.account, unit.sites, resolved)
    done += 1
    onProgress({
      done,
      total: units.length,
      account: unit.account.name,
      sites: unit.sites.length,
    })
    return rows
  })

  const results = perBatch.flat()
  results.sort((a, b) => {
    if (a.score == null && b.score == null) return 0
    if (a.score == null) return 1
    if (b.score == null) return -1
    return b.score - a.score || b.evidence.length - a.evidence.length
  })
  return { results, missing: results.filter((r) => r.unranked).length }
}

export function step5Path(outputDir, domain, rank) {
  const suffix = rank != null ? `-rank-${rank}` : ''
  return resolve(outputDir, domain, `05-discover${suffix}.json`)
}

export function step5BatchPath(outputDir, domain) {
  return resolve(outputDir, domain, '05-discover-batch.json')
}

export function renderDiscoverMarkdown(result) {
  const lines = [
    `# Discover — ${result.segment?.name || 'ICP segment'}`,
    '',
    `**Criteria:** ${result.criteria || ''}`,
    '',
  ]
  if (result.resolvedCriteria && result.resolvedCriteria !== result.criteria) {
    lines.push(`**Resolved:** ${result.resolvedCriteria}`, '')
  }
  if (result.ambiguity?.reading) {
    lines.push('## Reading', '', result.ambiguity.reading, '')
  }
  lines.push('## Rankings', '')
  for (const row of result.rankings || []) {
    lines.push(
      `- **${row.fitment}** (${row.score ?? '—'}) — ${row.address}`,
      `  ${row.evidence || 'No evidence'}`,
      '',
    )
  }
  return `${lines.join('\n')}\n`
}

/**
 * Full discover run: synthesize (with answers) then rank test corpus.
 */
export async function runDiscoverRanking({
  criteria,
  segment = null,
  answers = [],
  corpus = null,
  onProgress = () => {},
} = {}) {
  const startedAt = Date.now()
  const data = corpus || (await loadTestCorpus())
  const label = segment?.name || String(criteria || '').slice(0, 50)
  log('discover', `rank start — ${label} (${answers.length} clarification(s))`)
  onProgress({ phase: 'synthesizing', detail: 'Folding answers into one criteria' })

  const synthesis = await synthesizeCriteria(criteria, answers)
  log('discover', `synthesize done — ${String(synthesis.resolved || '').slice(0, 80)}…`)
  onProgress({ phase: 'ranking', detail: `${data.accounts.length} account(s), ${data.sites.length} site(s)` })

  const ranking = await rankByAccount({
    resolved: synthesis.resolved,
    data,
    onProgress: (p) => onProgress({ phase: 'ranking', detail: `${p.done}/${p.total} ${p.account}` }),
  })

  const scored = ranking.results.filter((row) => !row.unranked)
  if (!scored.length && ranking.results.length) {
    throw new Error(ranking.results[0]?.evidence || 'Rank failed for all test sites')
  }

  log('discover', `rank done — ${label} H=${ranking.results.filter((r) => r.fitment === 'High').length} M=${ranking.results.filter((r) => r.fitment === 'Medium').length} L=${ranking.results.filter((r) => r.fitment === 'Low').length}`)

  return {
    step: 5,
    mode: 'discover',
    ok: true,
    criteria: String(criteria || '').trim(),
    segment,
    corpus: data.stats,
    clarifications: answers,
    resolvedCriteria: synthesis.resolved,
    assumptions: synthesis.assumptions,
    rankings: ranking.results,
    stats: {
      ranked: scored.length,
      unranked: ranking.missing,
      high: ranking.results.filter((row) => row.fitment === 'High').length,
      medium: ranking.results.filter((row) => row.fitment === 'Medium').length,
      low: ranking.results.filter((row) => row.fitment === 'Low').length,
    },
    elapsedMs: Date.now() - startedAt,
    model: process.env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL,
  }
}

export function renderBatchDiscoverMarkdown(batch) {
  const lines = ['# Discover batch', '', batch.summary?.line || '', '']
  for (const row of batch.segments || []) {
    lines.push(`## ${row.segment?.rank ?? '?'}. ${row.segment?.name || 'Segment'}`, '')
    if (!row.ok) {
      lines.push(`**Failed:** ${row.error || 'unknown'}`, '')
      continue
    }
    lines.push(`**Criteria:** ${row.criteria || ''}`, '')
    if (row.resolvedCriteria && row.resolvedCriteria !== row.criteria) {
      lines.push(`**Resolved:** ${row.resolvedCriteria}`, '')
    }
    for (const site of row.rankings || []) {
      lines.push(`- **${site.fitment}** (${site.score ?? '—'}) — ${site.address}`)
    }
    lines.push('')
  }
  return `${lines.join('\n')}\n`
}

/**
 * Rank every segment sequentially. Failures on one segment do not stop the rest.
 */
export async function runBatchDiscoverRanking({ items = [], corpus = null, onProgress = () => {} } = {}) {
  const startedAt = Date.now()
  const data = corpus || (await loadTestCorpus())
  const results = []

  log('discover', `batch rank — ${items.length} segment(s)`)

  for (const item of items) {
    const label = item.segment?.name || `rank ${item.segment?.rank ?? '?'}`
    log('discover', `rank segment ${item.segment?.rank ?? '?'} — ${label}`)
    onProgress({ phase: 'ranking', detail: label })

    let answers = item.answers || []
    if (item.settlement?.length) {
      answers = settleConflict(item.originalAnswers || answers, item.settlement, item.collidingIndexes || [])
    }

    try {
      const row = await runDiscoverRanking({
        criteria: item.criteria,
        segment: item.segment,
        answers,
        corpus: data,
      })
      log('discover', `rank ok — ${label} (${row.stats?.ranked ?? 0} sites scored)`)
      results.push(row)
    } catch (err) {
      logError('discover', `rank failed — ${label}`, err)
      results.push({
        step: 5,
        mode: 'discover',
        ok: false,
        criteria: String(item.criteria || '').trim(),
        segment: item.segment,
        error: err.message,
        clarifications: answers,
      })
    }
  }

  const ok = results.filter((row) => row.ok).length
  const failed = results.length - ok

  const batch = {
    step: 5,
    mode: 'discover-batch',
    corpus: data.stats,
    segments: results,
    summary: {
      total: results.length,
      ok,
      failed,
      line: `${ok}/${results.length} segment(s) ranked`,
    },
    elapsedMs: Date.now() - startedAt,
    model: process.env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL,
  }
  log('discover', `batch done — ${batch.summary.line}`)
  return batch
}

export async function startDiscoverAmbiguity({ criteria, segment = null, corpus = null } = {}) {
  const data = corpus || (await loadTestCorpus())
  const ambiguity = await findAmbiguity(criteria, data)
  return {
    criteria: String(criteria || '').trim(),
    segment,
    corpus: data.stats,
    ambiguity,
  }
}

/**
 * Ambiguity check for every segment in parallel (corpus loaded once).
 */
export async function runBatchDiscoverAmbiguity({ segments = [], corpus = null } = {}) {
  const startedAt = Date.now()
  const data = corpus || (await loadTestCorpus())

  log('discover', `batch ambiguity — ${segments.length} segment(s)`)

  const results = await mapWithConcurrency(segments, RANK_CONCURRENCY, async (seg) => {
    const criteria = String(seg.criteria || '').trim()
    const label = seg.name || `rank ${seg.rank ?? '?'}`
    if (!criteria) {
      return { ok: false, segment: seg, criteria: '', error: 'Missing criteria.' }
    }
    try {
      const ambiguity = await findAmbiguity(criteria, data)
      return { ok: true, segment: seg, criteria, ambiguity }
    } catch (err) {
      logError('discover', `ambiguity failed — ${label}`, err)
      return { ok: false, segment: seg, criteria, error: err.message }
    }
  })

  const ok = results.filter((row) => row.ok).length
  log('discover', `batch ambiguity done — ${ok}/${results.length} ok`)

  return {
    corpus: data.stats,
    segments: results,
    summary: { total: results.length, ok, failed: results.length - ok },
    elapsedMs: Date.now() - startedAt,
  }
}

/**
 * Conflict check for every answered segment in parallel.
 */
export async function runBatchDiscoverConflicts({ items = [] } = {}) {
  log('discover', `batch conflicts — ${items.length} segment(s)`)

  const results = await mapWithConcurrency(items, RANK_CONCURRENCY, async (item) => {
    const label = item.segment?.name || `rank ${item.segment?.rank ?? '?'}`
    try {
      const conflict = await findAnswerConflicts(item.criteria, item.answers || [])
      return { ...item, ok: true, conflict }
    } catch (err) {
      logError('discover', `conflicts failed — ${label}`, err)
      return { ...item, ok: false, error: err.message }
    }
  })

  const conflicts = results.filter((row) => row.conflict?.conflict).length
  log('discover', `batch conflicts done — ${conflicts} conflict(s)`)
  return { segments: results }
}

export { loadTestCorpus }

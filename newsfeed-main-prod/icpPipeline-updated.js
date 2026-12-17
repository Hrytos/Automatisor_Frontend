import { listAccountsForIcpMatching } from '../api/icp.js'
import { listTeamResearchSiteMap } from '../api/teamResearch.js'
import { flattenContextColumn } from '../lib/icpFlatten.js'
import { createChatCompletion, getAssistantContent } from '../lib/openaiClient.js'
import { DEFAULT_OPENAI_MODEL } from '../lib/openaiModel.js'
import { mapWithConcurrency } from '../lib/mapWithConcurrency.js'
import { logoUrlForDomain } from '../utils/logo.js'
import ambiguityPrompt from '../prompts/icp/ambiguity.md?raw'
import conflictsPrompt from '../prompts/icp/conflicts.md?raw'
import synthesizePrompt from '../prompts/icp/synthesize.md?raw'
import rankPrompt from '../prompts/icp/rank.md?raw'
import { sortRowsByIcpFitmentDesc } from '../lib/fitSort.js'

export const FREE_TEXT_OPTION = { label: 'Something else — type your own answer', freeText: true }
export const HIGH_AT = 0.8
export const MEDIUM_AT = 0.4
export const CHUNK_SIZE = 15
export const RANK_CONCURRENCY = 2

function fill(template, values) {
  let out = template
  for (const [key, value] of Object.entries(values)) out = out.replaceAll(`{{${key}}}`, value)
  return out
}

async function completeJson(prompt) {
  const payload = await createChatCompletion({
    model: DEFAULT_OPENAI_MODEL,
    response_format: { type: 'json_object' },
    messages: [{ role: 'user', content: prompt }],
  })
  const text = getAssistantContent(payload)
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`Model returned non-JSON: ${String(text).slice(0, 200)}`)
  }
}

function factsFrom(column) {
  const out = []
  for (const fact of flattenContextColumn(column)) {
    const text = String(fact.description || '').trim()
    if (!text) continue
    out.push({ section: fact.section, label: fact.label, text })
  }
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

/**
 * Team-scoped research corpus — only portfolio accounts/sites for the signed-in team.
 */
export async function loadTeamCorpus() {
  const [portfolio, researchBySiteId] = await Promise.all([
    listAccountsForIcpMatching(),
    listTeamResearchSiteMap(),
  ])

  const accounts = []
  const sites = []

  for (const account of portfolio) {
    const accountFacts = []
    const accountSites = []

    for (const facility of account.facilities || []) {
      const siteId = String(facility.key || '').trim()
      if (!siteId) continue
      const research = researchBySiteId.get(siteId)
      if (!research) continue

      if (!accountFacts.length) {
        accountFacts.push(...factsFrom(research.account_level_context))
      }

      const siteFacts = factsFrom(research.site_level_context)
      if (!siteFacts.length) continue

      const site = {
        siteId,
        accountId: account.id,
        address: research.site_address || facility.address || '',
        accountName: account.name,
        facts: siteFacts,
        account,
      }
      accountSites.push(site)
      sites.push(site)
    }

    if (!accountSites.length) continue
    accounts.push({
      accountId: account.id,
      name: account.name,
      facts: accountFacts,
      sites: accountSites,
      portfolio: account,
    })
  }

  return { accounts, sites }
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

/** True when the model named at least one site whose band depends on the answer. */
function namesSitesThatMove(question) {
  const value = question?.sites_that_move
  const text = (Array.isArray(value) ? value.join(' ') : String(value ?? '')).trim()
  return Boolean(text) && !/^(none|n\/a|no sites?|nothing)\b/i.test(text)
}

export async function findAmbiguity(criteria, data) {
  const text = String(criteria || '').trim()
  const raw = await completeJson(
    fill(ambiguityPrompt, {
      CRITERIA: text,
      CORPUS: renderCorpus(data),
      SITE_COUNT: String(data.sites.length),
      ACCOUNT_COUNT: String(data.accounts.length),
    }),
  )
  const drafted = (Array.isArray(raw?.questions) ? raw.questions : []).slice(0, 4)
  const dropped = drafted
    .filter((question) => !namesSitesThatMove(question))
    .map((question) => ({ question: question.question, reason: 'Named no site that would move.' }))
  const questions = normalizeQuestions({ questions: drafted.filter(namesSitesThatMove) })
  return {
    ambiguous: raw?.ambiguous === true && questions.length > 0,
    reading: String(raw?.reading || '').trim(),
    questions,
    dropped,
    sites: data.sites.length,
    accounts: data.accounts.length,
  }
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

/** One clarifying question plus what the user chose for it. */
function answerRecord(question, answerState) {
  const entry = answerState?.[question.id]
  const selected = String(entry?.selected || '')
  const chosen = question.options.find((option) => option.label === selected)
  const freeText = chosen?.freeText ? String(entry?.customText || '').trim() : ''
  return {
    id: question.id,
    question: question.question,
    grounding: question.grounding || '',
    options: question.options.map((option) => option.label),
    selected,
    free_text: freeText || null,
  }
}

/**
 * Payload for the ICP_discovery_logging table — every clarifying question asked,
 * the options offered, what the user picked, and how any conflict was settled.
 * Review-only; nothing here feeds scoring.
 *
 * `conflict.colliding` must be snapshotted at settle time (see
 * handleSettleConflict) because collidingIndexes stop pointing at the right
 * answers once settleConflict rebuilds the list.
 */
export function buildQuestionLog({ reading, questions, answers, conflict, conflictAnswer } = {}) {
  const conflictQuestion = conflict?.questions?.[0]

  return {
    reading: String(reading || '').trim(),
    clarifications: (questions || []).map((question) => answerRecord(question, answers)),
    conflict:
      conflict?.conflict && conflictQuestion
        ? {
            why: conflict.why || '',
            colliding: Array.isArray(conflict.colliding) ? conflict.colliding : [],
            ...answerRecord(conflictQuestion, conflictAnswer),
          }
        : null,
  }
}

export function defaultAnswers(questions) {
  return (questions || [])
    .map((question) => {
      const first = question.options.find((option) => !option.freeText) || question.options[0]
      if (!first?.label) return null
      return { id: question.id, question: question.question, answer: first.label }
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

export async function findAnswerConflicts(criteria, answers) {
  if (!answers?.length) {
    return { conflict: false, why: '', collidingIndexes: [], questions: [] }
  }

  try {
    const raw = await completeJson(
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
    return {
      conflict,
      why,
      collidingIndexes: conflict ? collidingIndexes : [],
      questions: conflict ? questions : [],
    }
  } catch (err) {
    console.error(`[icp] conflict check failed: ${err.message}`)
    return { conflict: false, why: '', collidingIndexes: [], questions: [], failed: true }
  }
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

  try {
    const raw = await completeJson(
      fill(synthesizePrompt, { CRITERIA: text, QA: renderClarifications(answers) }),
    )
    return {
      resolved: String(raw?.resolved || '').trim() || text,
      assumptions: (Array.isArray(raw?.assumptions) ? raw.assumptions : [])
        .map((x) => String(x).trim())
        .filter(Boolean),
    }
  } catch (err) {
    // Ranking on the original line would silently drop every answer the user gave.
    console.error(`[icp] synthesize failed: ${err.message}`)
    throw new Error(
      'Your answers could not be folded into the criteria, so nothing was scored. Try again in a moment.',
    )
  }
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
    accountName: site.accountName,
    address: site.address,
    score,
    confidence: bandFor(score),
    evidence,
    account: site.account,
  }
}

function unranked(site, reason) {
  return {
    siteId: site.siteId,
    accountName: site.accountName,
    address: site.address,
    score: null,
    confidence: 'Unranked',
    evidence: reason,
    unranked: true,
    account: site.account,
  }
}

function localityKey(site) {
  const parts = String(site.address || '')
    .toLowerCase()
    .split(',')
    .map((part) => part.trim())
  const street = parts[0] || ''
  const city = parts[1] || ''
  const state = (parts[2] || '').replace(/\s*\d{5}(-\d{4})?\s*$/, '').trim()
  const streetName = street.replace(/^\d+\s*/, '').replace(/^(n|s|e|w|ne|nw|se|sw)\.?\s+/, '')
  return `${state}|${city}|${streetName}|${street}`
}

function localityGroups(sites) {
  const groups = new Map()
  for (const site of sites) {
    const key = localityKey(site).split('|').slice(0, 3).join('|')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(site)
  }
  return [...groups.values()].sort((a, b) => b.length - a.length)
}

function batches(accounts) {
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

async function rankOnce(account, sites, resolved) {
  const prompt = fill(rankPrompt, {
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

export async function rankByAccount({ resolved, data, onProgress = () => {} }) {
  const units = batches(data.accounts)
  let done = 0
  const perBatch = await mapWithConcurrency(units, RANK_CONCURRENCY, async (unit) => {
    const primarySite = unit.sites[0]
    onProgress({
      done,
      total: units.length,
      account: unit.account.name,
      address: primarySite?.address || '',
      sites: unit.sites.length,
    })
    const rows = await rankChunk(unit.account, unit.sites, resolved)
    done += 1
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

export function toUiMatchRow(row) {
  const account = row.account || {}
  const peopleTotal = account.peopleTotal || 0
  const peopleActive = account.peopleActive || 0
  const fitment = row.confidence === 'Unranked' ? 'Unranked' : row.confidence
  return {
    key: `${account.id || row.accountId || 'acct'}:${row.siteId}`,
    account_id: account.id,
    account_name: account.name || row.accountName,
    account_logo: account.logo || logoUrlForDomain(account.domain),
    site_id: row.siteId,
    facility_address: row.address,
    fitment,
    reason: row.evidence || '',
    score: row.score,
    people_active: peopleActive,
    people_total: peopleTotal,
    account_facilities_total: account.facilities?.length || 0,
    facility: row.address,
    account: {
      name: account.name || row.accountName,
      logo: account.logo || logoUrlForDomain(account.domain),
    },
    peopleActive,
    peopleTotal,
  }
}

export function sortByFitment(rows) {
  return sortRowsByIcpFitmentDesc(rows || [])
}

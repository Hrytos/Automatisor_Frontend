import { apiJob, apiPost } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'
import { logoUrlForDomain } from '../utils/logo.js'
import { sortRowsByIcpFitmentDesc } from '../lib/fitSort.js'

/**
 * Qualify pipeline. Model calls (ambiguity, conflicts, synthesis, ranking) run in the
 * backend (backend/app/domain/icp_pipeline.py); the answer bookkeeping stays here.
 */

export const FREE_TEXT_OPTION = { label: 'Something else — type your own answer', freeText: true }
export const HIGH_AT = 0.8
export const MEDIUM_AT = 0.4
export const CHUNK_SIZE = 15
export const RANK_CONCURRENCY = 2

/**
 * Team-scoped research corpus — only portfolio accounts/sites for the signed-in team.
 */
export async function loadTeamCorpus() {
  const teamId = await getTeamId()
  return apiPost('/icp-pipeline/load-corpus', { teamId })
}

export async function findAmbiguity(criteria, data) {
  return apiJob('/icp-pipeline/find-ambiguity', { criteria: String(criteria || '').trim(), data })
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

export async function findAnswerConflicts(criteria, answers) {
  if (!answers?.length) {
    return { conflict: false, why: '', collidingIndexes: [], questions: [] }
  }
  try {
    return await apiJob('/icp-pipeline/find-answer-conflicts', { criteria, answers })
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
    return await apiJob('/icp-pipeline/synthesize-criteria', { criteria: text, answers })
  } catch (err) {
    console.error(`[icp] synthesize fallback: ${err.message}`)
    return { resolved: text, assumptions: [], failed: true }
  }
}

export function bandFor(score) {
  if (score >= HIGH_AT) return 'High'
  if (score >= MEDIUM_AT) return 'Medium'
  return 'Low'
}

export async function rankByAccount({ resolved, data, onProgress = () => {} }) {
  return apiJob('/icp-pipeline/rank-by-account', { resolved, data }, { onProgress })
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

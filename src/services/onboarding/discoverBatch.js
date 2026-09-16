/**
 * Onboarding step 4 — batch Discover (ambiguity → conflicts → rank) on team corpus.
 * Uses production icpPipeline (browser + authenticated OpenAI proxy).
 */

import { mapWithConcurrency } from '../../lib/mapWithConcurrency.js'
import {
  collectAnswers,
  findAmbiguity,
  findAnswerConflicts,
  loadTeamCorpus,
  rankByAccount,
  settleConflict,
  synthesizeCriteria,
  toUiMatchRow,
} from '../icpPipeline.js'

const CONCURRENCY = 4

function ambiguityConcurrency(segmentCount) {
  return Math.max(1, Math.min(CONCURRENCY, segmentCount || 1))
}

export async function batchAmbiguity(segments, corpus = null, { onProgress } = {}) {
  onProgress?.('Loading facility research…')
  const data = corpus || (await loadTeamCorpus())
  if (!data.sites.length) {
    throw new Error('No sites with research are ready to score yet.')
  }

  const total = segments.length
  const parallel = ambiguityConcurrency(total)
  let finished = 0

  if (parallel > 1) {
    onProgress?.(`Checking ${total} segment(s) in parallel (up to ${parallel} at a time)…`)
  }

  const results = await mapWithConcurrency(segments, parallel, async (segment, index) => {
    const label = segment.name || `Segment ${segment.rank ?? index + 1}`
    if (parallel === 1) {
      onProgress?.(`Checking ${index + 1} of ${total}: ${label}…`)
    }
    const criteria = String(segment.criteria || '').trim()
    if (!criteria) return { ok: false, segment, error: 'Missing criteria.' }
    try {
      const ambiguity = await findAmbiguity(criteria, data)
      finished += 1
      onProgress?.(
        parallel > 1
          ? `Checked ${finished} of ${total} segment(s) (${label})…`
          : `Checked ${finished} of ${total} segment(s)…`,
      )
      return { ok: true, segment, criteria, ambiguity }
    } catch (err) {
      finished += 1
      onProgress?.(
        parallel > 1
          ? `Checked ${finished} of ${total} segment(s) (${label} — skipped)…`
          : `Checked ${finished} of ${total} segment(s)…`,
      )
      return { ok: false, segment, criteria, error: err.message }
    }
  })

  return { corpus: data, segments: results }
}

export async function batchConflicts(items) {
  const results = await mapWithConcurrency(items, CONCURRENCY, async (item) => {
    try {
      const conflict = await findAnswerConflicts(item.criteria, item.answers || [])
      if (conflict.failed) {
        return { ...item, ok: false, error: 'Conflict check failed — try again.' }
      }
      return { ...item, ok: true, conflict }
    } catch (err) {
      return { ...item, ok: false, error: err.message }
    }
  })
  return { segments: results }
}

function resolveAnswers({ answers, settlement, collidingIndexes, originalAnswers }) {
  let finalAnswers = answers || []
  if (settlement?.length) {
    finalAnswers = settleConflict(originalAnswers || finalAnswers, settlement, collidingIndexes || [])
  }
  return finalAnswers
}

/** Fold Q&A into one final criteria statement (synthesize.md). */
export async function synthesizeSegment({
  criteria,
  answers,
  settlement,
  collidingIndexes,
  originalAnswers,
}) {
  const finalAnswers = resolveAnswers({ answers, settlement, collidingIndexes, originalAnswers })
  const synthesis = await synthesizeCriteria(criteria, finalAnswers)
  return {
    resolvedCriteria: synthesis.resolved,
    clarifications: finalAnswers,
  }
}

export async function batchSynthesize(items) {
  const results = await mapWithConcurrency(items, CONCURRENCY, async (item) => {
    try {
      const out = await synthesizeSegment(item)
      return { ...item, ok: true, ...out }
    } catch (err) {
      return { ...item, ok: false, error: err.message }
    }
  })
  return { segments: results }
}

export async function rankSegment({
  segment,
  criteria,
  answers,
  corpus,
  settlement,
  collidingIndexes,
  originalAnswers,
  resolvedCriteria: preResolved,
}) {
  const finalAnswers = resolveAnswers({ answers, settlement, collidingIndexes, originalAnswers })
  const resolved = preResolved || (await synthesizeCriteria(criteria, finalAnswers)).resolved
  const ranking = await rankByAccount({ resolved, data: corpus })
  const scored = ranking.results.filter((row) => !row.unranked).map((row) => {
    const ui = toUiMatchRow(row)
    return { ...ui, fitment: ui.fitment === 'Unranked' ? 'Low' : ui.fitment }
  })

  if (!scored.length && ranking.results.length) {
    throw new Error(ranking.results[0]?.evidence || 'Rank failed for all sites')
  }

  return {
    ok: true,
    segment,
    criteria,
    resolvedCriteria: resolved,
    clarifications: finalAnswers,
    rankings: scored,
    stats: {
      ranked: scored.length,
      high: scored.filter((r) => r.fitment === 'High').length,
      medium: scored.filter((r) => r.fitment === 'Medium').length,
      low: scored.filter((r) => r.fitment === 'Low').length,
    },
  }
}

export async function batchRank(items, corpus = null) {
  const data = corpus || (await loadTeamCorpus())
  const results = []

  for (const item of items) {
    try {
      results.push(
        await rankSegment({
          ...item,
          corpus: data,
          resolvedCriteria: item.resolvedCriteria,
        }),
      )
    } catch (err) {
      results.push({
        ok: false,
        segment: item.segment,
        criteria: item.criteria,
        error: err.message,
      })
    }
  }

  return { segments: results }
}

export function collectAnswersPrefixed(questions, answers, prefix = '') {
  return (questions || [])
    .map((question) => {
      const key = prefix ? `${prefix}:${question.id}` : question.id
      const entry = answers[key]
      if (!entry?.selected) return null
      const chosen = question.options.find((option) => option.label === entry.selected)
      const answer = chosen?.freeText ? String(entry.customText || '').trim() : entry.selected
      if (!answer) return null
      return { id: question.id, question: question.question, answer }
    })
    .filter(Boolean)
}

export { loadTeamCorpus }

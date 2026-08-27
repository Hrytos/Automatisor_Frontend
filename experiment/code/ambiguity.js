import { readPrompt } from './env.js'
import { completeJson } from './openai.js'
import { renderCorpus } from './corpus.js'

const AMBIGUITY_TEMPLATE = readPrompt('ambiguity.md')
const CONFLICTS_TEMPLATE = readPrompt('conflicts.md')

/** Always the last option on every question. */
export const FREE_TEXT_OPTION = { label: 'Something else — type your own answer', freeText: true }

function fill(template, values) {
  let out = template
  for (const [key, value] of Object.entries(values)) out = out.replaceAll(`{{${key}}}`, value)
  return out
}


function normalizeQuestions(raw) {
  return (Array.isArray(raw?.questions) ? raw.questions : [])
    .slice(0, 4)
    .map((question, index) => ({
      id: question.id || `q${index + 1}`,
      question: String(question.question || '').trim(),
      grounding: String(question.grounding || '').trim(),
      sitesThatMove: String(question.sites_that_move || '').trim(),
      whyItMatters: String(question.why_it_matters || '').trim(),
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

/**
 * Decide whether the criteria is ambiguous, and if so ask about it.
 *
 * Always recomputed, never written to disk — the CLI and the browser UI ask the same
 * question set for the same criteria.
 *
 * These were once cached per criteria so that "option 2" meant the same thing across two
 * runs. The key was the criteria plus the site count, which left two ways to be silently
 * wrong: rewriting the research did not invalidate it, and neither did editing
 * prompts/ambiguity.md — a prompt change would appear to do nothing while the old
 * questions were served from disk. Repeatable answers are not worth handing someone
 * yesterday's questions.
 */
export async function findAmbiguity(criteria, data) {
  const text = String(criteria || '').trim()

  const raw = await completeJson(
    fill(AMBIGUITY_TEMPLATE, {
      CRITERIA: text,
      CORPUS: renderCorpus(data),
      SITE_COUNT: String(data.sites.length),
      ACCOUNT_COUNT: String(data.accounts.length),
    }),
  )

  const questions = normalizeQuestions(raw)
  const result = {
    ambiguous: raw?.ambiguous === true && questions.length > 0,
    reading: String(raw?.reading || '').trim(),
    considered: (Array.isArray(raw?.considered) ? raw.considered : []).map((c) => String(c).trim()).filter(Boolean),
    questions,
  }

  return result
}

/** The answered questions, rendered the way the transcripts write them. */
export function renderClarifications(answers) {
  if (!answers?.length) return ''
  return answers.map((a) => `Q: ${a.question}\nA: ${a.answer}`).join('\n\n')
}

/**
 * After the user has answered, check whether any two answers cannot both govern
 * the same site. If they collide, return one follow-up question — do not pick a
 * winner. Ranking (and synthesis) only run once the answers are compatible.
 */
export async function findAnswerConflicts(criteria, answers) {
  if (!answers?.length) {
    return { conflict: false, why: '', collidingIndexes: [], questions: [] }
  }

  try {
    const raw = await completeJson(
      fill(CONFLICTS_TEMPLATE, {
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
    console.error(`[conflicts] skipping follow-up: ${err.message}`)
    return { conflict: false, why: '', collidingIndexes: [], questions: [], failed: true }
  }
}

/**
 * Glue words, plus the vocabulary every option shares. Matching on "site", "evidence" or
 * "qualifies" would mark every answer as implicated; the signal is in the words that make
 * one answer different from another — "pallet", "capacity", "powered", "shifts", "floor".
 */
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

/**
 * Did the model's own explanation actually implicate this answer?
 *
 * The model is asked to quote the answers that cannot both hold, and it usually does. When
 * it names an answer it never quoted, that answer is about some other dimension entirely —
 * that is how a definition of "single pallet jack" got swept into an evidence-scope
 * collision and deleted along with it.
 */
export function implicatedBy(answerText, explanation) {
  const words = distinctiveWords(answerText)
  // Too short to judge — keeping it in is the safe direction (see verifyColliding).
  if (words.length < 2) return true
  const haystack = ` ${String(explanation || '').toLowerCase()} `
  const hits = words.filter((word) => haystack.includes(word)).length
  return hits >= 2 && hits / words.length >= 0.4
}

/**
 * Drop from the collision list any answer the model's explanation never touches.
 *
 * The two errors are not symmetric. Keeping an answer that really did collide is
 * self-correcting: the loop re-checks after every settlement and will raise it again.
 * Deleting an answer that did not collide is silent and permanent — the user's decision
 * disappears from the criteria with nothing in the report to show it. So this leans towards
 * keeping, and falls back to the model's own list when it cannot verify two.
 */
export function verifyColliding(claimedIndexes, answers, explanation) {
  const verified = (claimedIndexes || []).filter((index) =>
    implicatedBy(answers?.[index]?.answer, explanation),
  )
  if (verified.length >= 2) {
    const dropped = (claimedIndexes || []).filter((index) => !verified.includes(index))
    for (const index of dropped) {
      console.warn(
        `[conflicts] keeping answer ${index + 1} — the collision explanation never mentions it`,
      )
    }
    return verified
  }
  return claimedIndexes || []
}

/** 1-based answer numbers from the model → 0-based indexes into the answers array. */
function normalizeCollidingIndexes(raw, answerCount) {
  const nums = (Array.isArray(raw) ? raw : [])
    .map((n) => Number(n))
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= answerCount)
  return [...new Set(nums.map((n) => n - 1))].sort((a, b) => a - b)
}

/**
 * Replace the colliding answers with the user's settlement. Leaving both rules in
 * the trail is what made --auto re-collide and forced synthesis to pick a winner.
 */
export function settleConflict(answers, settlementAnswers, collidingIndexes) {
  const drop = new Set(collidingIndexes || [])
  if (!drop.size || !settlementAnswers?.length) {
    return [...(answers || []), ...(settlementAnswers || [])]
  }
  const kept = (answers || []).filter((_, index) => !drop.has(index))
  const settled = settlementAnswers.map((answer) => ({ ...answer, settlement: true }))
  return [...kept, ...settled]
}

import { supabase } from '../lib/supabaseClient.js'
import { getTeamId } from '../lib/teamId.js'
import { assertCanSaveSolutionCount } from '../plans/assertPlan.js'

const DEFAULT_SOLUTIONS = [{ key: 1, name: '', description: '', goodFit: '', badFit: '' }]

function textField(value) {
  if (value == null) return ''
  return typeof value === 'string' ? value.trim() : String(value).trim()
}

function parseSolutionPayload(raw) {
  if (!raw) return { solutions: [...DEFAULT_SOLUTIONS] }

  if (typeof raw === 'object' && !Array.isArray(raw)) {
    if (Array.isArray(raw.solutions) && raw.solutions.length) {
      return {
        solutions: raw.solutions.map((s, i) => ({
          key: s.key ?? i + 1,
          name: s.name ?? '',
          description: s.description ?? '',
          goodFit: s.goodFit ?? '',
          badFit: s.badFit ?? '',
        })),
      }
    }
  }

  const text = String(raw).trim()
  if (!text) return { solutions: [...DEFAULT_SOLUTIONS] }
  try {
    const parsed = JSON.parse(text)
    return parseSolutionPayload(parsed)
  } catch {
    return { solutions: [{ key: 1, name: '', description: text, goodFit: '', badFit: '' }] }
  }
}

export function formatSolutionForPrompt(raw) {
  const { solutions } = parseSolutionPayload(raw)
  const parts = []
  for (const [index, s] of solutions.entries()) {
    const fallback = solutions.length > 1 ? `Solution ${index + 1}` : 'Solution'
    const label = textField(s.name) || fallback
    const blocks = []
    if (textField(s.description)) blocks.push(textField(s.description))
    if (textField(s.goodFit)) blocks.push(`Good fit: ${textField(s.goodFit)}`)
    if (textField(s.badFit)) blocks.push(`Bad fit: ${textField(s.badFit)}`)
    if (blocks.length) parts.push(`${label}\n${blocks.join('\n')}`)
  }
  return parts.join('\n\n').trim()
}

/**
 * A solution can drive signals / insights / fitment only when the seller has described
 * the offering, a good-fit facility, and a bad-fit facility.
 */
export function isSolutionUsable(solution) {
  return (
    !!textField(solution?.description) &&
    !!textField(solution?.goodFit) &&
    !!textField(solution?.badFit)
  )
}

export function hasUsableSolution(solutions) {
  return (solutions || []).some(isSolutionUsable)
}

async function loadSolutionRow() {
  const teamId = await getTeamId()
  const { data, error } = await supabase
    .from('automatisor_team')
    .select('solution, updated_at')
    .eq('team_id', teamId)
    .single()
  if (error) throw new Error(`Failed to load solution: ${error.message}`)
  return { teamId, solution: data?.solution ?? null, updatedAt: data?.updated_at ?? null }
}

/**
 * Seller product/solution on the active team (not per target account).
 * accountId kept for call-site compatibility; ignored.
 */
export async function getSolution(_accountId) {
  const { solution } = await loadSolutionRow()
  return formatSolutionForPrompt(solution)
}

export async function getTeamSolutions() {
  const { solution, updatedAt } = await loadSolutionRow()
  return { ...parseSolutionPayload(solution), updatedAt }
}

/** Team has at least one fully described solution (Settings → Section 1). */
export async function isSolutionReady() {
  const { solution } = await loadSolutionRow()
  return hasUsableSolution(parseSolutionPayload(solution).solutions)
}

export async function updateSolution(solution) {
  const teamId = await getTeamId()
  const value =
    typeof solution === 'string'
      ? parseSolutionPayload(solution)
      : solution ?? { solutions: DEFAULT_SOLUTIONS }
  const updatedAt = new Date().toISOString()
  const { data, error } = await supabase
    .from('automatisor_team')
    .update({ solution: value, updated_at: updatedAt })
    .eq('team_id', teamId)
    .select('updated_at')
    .single()
  if (error) throw new Error(`Failed to update solution: ${error.message}`)
  return data?.updated_at ?? updatedAt
}

export async function saveTeamSolutions(solutions) {
  const rows = Array.isArray(solutions) ? solutions : []
  await assertCanSaveSolutionCount(rows.length || 1)
  return updateSolution({ solutions: rows.length ? rows : DEFAULT_SOLUTIONS })
}

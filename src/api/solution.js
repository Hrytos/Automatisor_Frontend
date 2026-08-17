import { supabase } from '../lib/supabaseClient.js'
import { getTeamId } from '../lib/teamId.js'

const DEFAULT_SOLUTIONS = [{ key: 1, description: '', goodFit: '', badFit: '' }]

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
    return { solutions: [{ key: 1, description: text, goodFit: '', badFit: '' }] }
  }
}

export function formatSolutionForPrompt(raw) {
  const { solutions } = parseSolutionPayload(raw)
  const parts = []
  for (const [index, s] of solutions.entries()) {
    const label = solutions.length > 1 ? `Solution ${index + 1}` : 'Solution'
    const blocks = []
    if (textField(s.description)) blocks.push(textField(s.description))
    if (textField(s.goodFit)) blocks.push(`Good fit: ${textField(s.goodFit)}`)
    if (textField(s.badFit)) blocks.push(`Bad fit: ${textField(s.badFit)}`)
    if (blocks.length) parts.push(`${label}\n${blocks.join('\n')}`)
  }
  return parts.join('\n\n').trim()
}

async function loadSolutionRow() {
  const teamId = await getTeamId()
  const { data, error } = await supabase
    .from('automatisor_team')
    .select('solution')
    .eq('team_id', teamId)
    .single()
  if (error) throw new Error(`Failed to load solution: ${error.message}`)
  return { teamId, solution: data?.solution ?? null }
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
  const { solution } = await loadSolutionRow()
  return parseSolutionPayload(solution)
}

export async function updateSolution(solution) {
  const teamId = await getTeamId()
  const value =
    typeof solution === 'string'
      ? parseSolutionPayload(solution)
      : solution ?? { solutions: DEFAULT_SOLUTIONS }
  const { error } = await supabase
    .from('automatisor_team')
    .update({ solution: value, updated_at: new Date().toISOString() })
    .eq('team_id', teamId)
  if (error) throw new Error(`Failed to update solution: ${error.message}`)
}

export async function saveTeamSolutions(solutions) {
  await updateSolution({ solutions })
}

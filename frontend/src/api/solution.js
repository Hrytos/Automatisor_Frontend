import { apiPost } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'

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

/**
 * Seller product/solution on the active team (not per target account).
 * accountId kept for call-site compatibility; ignored.
 */
export async function getSolution(_accountId) {
  const teamId = await getTeamId()
  return apiPost('/solution/get-solution', { teamId })
}

export async function getTeamSolutions() {
  const teamId = await getTeamId()
  return apiPost('/solution/get-team-solutions', { teamId })
}

/** Team has at least one fully described solution (Settings → Section 1). */
export async function isSolutionReady() {
  const teamId = await getTeamId()
  return apiPost('/solution/is-solution-ready', { teamId })
}

export async function updateSolution(solution) {
  const teamId = await getTeamId()
  return apiPost('/solution/update-solution', { teamId, solution })
}

/** Plan limit on solution count is checked by the backend before saving. */
export async function saveTeamSolutions(solutions) {
  const teamId = await getTeamId()
  return apiPost('/solution/save-team-solutions', {
    teamId,
    solutions: Array.isArray(solutions) ? solutions : [],
  })
}

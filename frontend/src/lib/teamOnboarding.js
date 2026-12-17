import { apiPost } from './apiClient.js'
import { getTeamId } from './teamId.js'
import { reportError } from './sentry.js'

/** Load setup-wizard completion for the active (or given) team. */
const ONBOARDING_TTL_MS = 10_000
const onboardingCache = new Map()

export async function fetchTeamOnboardingComplete(teamId) {
  const tid = String(teamId || (await getTeamId())).trim()
  if (!tid) throw new Error('No active team for onboarding state.')

  const hit = onboardingCache.get(tid)
  if (hit?.promise) return hit.promise
  if (hit && Date.now() - hit.at < ONBOARDING_TTL_MS) return hit.value

  const promise = queryTeamOnboardingComplete(tid)
  onboardingCache.set(tid, { promise })
  try {
    const value = await promise
    onboardingCache.set(tid, { value, at: Date.now() })
    return value
  } catch (error) {
    onboardingCache.delete(tid)
    throw error
  }
}

async function queryTeamOnboardingComplete(tid) {
  return apiPost('/team/fetch-team-onboarding-complete', { teamId: tid })
}

/** Mark the setup wizard complete for this team. */
export async function markTeamOnboardingComplete(teamId) {
  const tid = String(teamId || (await getTeamId())).trim()
  if (!tid) throw new Error('No active team to complete onboarding.')
  onboardingCache.delete(tid)
  try {
    await apiPost('/team/mark-team-onboarding-complete', { teamId: tid })
  } catch (err) {
    reportError(err, { area: 'onboarding.complete_team_rpc', teamId: tid })
    throw err
  }
}

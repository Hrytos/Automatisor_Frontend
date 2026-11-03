import { apiPost } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'
import { clearProcessingEligibilityCache } from './processingEligibility.js'

/**
 * Load merged plan entitlements + usage for the current (or given) team.
 * @param {string} [teamId]
 */
export async function getTeamPlanContext(teamId) {
  const tid = teamId || (await getTeamId())
  const hit = planContextCache.get(tid)
  if (hit?.promise) return hit.promise
  if (hit?.value && Date.now() - hit.at < PLAN_CONTEXT_TTL_MS) return hit.value

  const promise = loadWithOneRetry(tid)
  planContextCache.set(tid, { promise })
  try {
    const value = await promise
    planContextCache.set(tid, { value, at: Date.now() })
    return value
  } catch (error) {
    planContextCache.delete(tid)
    throw error
  }
}

// One plan context costs ~8 requests. Pages poll and refresh often, so share the result briefly
// and join any load already in flight. Mutations call refreshTeamPlanContext to bypass this.
const PLAN_CONTEXT_TTL_MS = 10_000
const planContextCache = new Map()

/** Drop cached plan contexts, e.g. when the user switches team. */
export function clearTeamPlanContextCache() {
  planContextCache.clear()
}

// Supabase's gateway sometimes answers 502/503/504 for a moment (the browser reports it as a
// CORS or "Failed to fetch" error). Those clear on their own, so try once more before failing.
const TRANSIENT_ERROR = /failed to fetch|networkerror|network error|load failed|502|503|504|bad gateway|gateway|timeout/i
const RETRY_DELAY_MS = 700

async function loadWithOneRetry(tid) {
  try {
    return await loadTeamPlanContext(tid)
  } catch (error) {
    if (!TRANSIENT_ERROR.test(String(error?.message || ''))) throw error
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS))
    return loadTeamPlanContext(tid)
  }
}

async function loadTeamPlanContext(tid) {
  return apiPost('/plans/get-team-plan-context', { teamId: tid })
}

/** Force-fresh plan + FIFO usage (clears session eligibility cache first). */
export async function refreshTeamPlanContext(teamId) {
  clearProcessingEligibilityCache()
  planContextCache.clear()
  return getTeamPlanContext(teamId)
}

export function hasIntegration(entitlements, key) {
  return !!entitlements?.features?.integrations?.[key]
}

/** Plan feature flags (e.g. discover_geo, qualify_icp). */
export function hasFeature(entitlements, key) {
  return !!entitlements?.features?.[key]
}

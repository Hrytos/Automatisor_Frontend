import { listIcpSegments } from '../api/icp.js'
import { PlanLimitError } from './assertPlan.js'
import {
  IDEAL_FACILITY_PROFILE_LIMIT_KEY,
  countUserIdealFacilityProfiles,
  idealFacilityProfileLimit,
  idealFacilityProfileLimitMessage,
} from './idealFacilityProfileCount.js'
import { getTeamPlanContext } from './resolveTeamPlan.js'

export {
  IDEAL_FACILITY_PROFILE_LIMIT_KEY,
  ONBOARDING_IFP_SOURCE,
  countUserIdealFacilityProfiles,
  idealFacilityProfileLimit,
  idealFacilityProfileLimitMessage,
  isOnboardingIdealFacilityProfile,
} from './idealFacilityProfileCount.js'

export async function assertCanCreateIdealFacilityProfile({ teamId, planContext } = {}) {
  const plan = planContext || (await getTeamPlanContext(teamId))
  const limit = idealFacilityProfileLimit(plan)
  if (limit == null) return plan

  const segments = await listIcpSegments(plan.teamId || teamId)
  const used = countUserIdealFacilityProfiles(segments)
  if (used >= limit) {
    throw new PlanLimitError({
      feature: IDEAL_FACILITY_PROFILE_LIMIT_KEY,
      used,
      limit,
      planId: plan.planId,
      planName: plan.planName,
      message: idealFacilityProfileLimitMessage(plan.planName || 'plan', limit),
    })
  }
  return plan
}

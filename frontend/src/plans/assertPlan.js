import { canAddMore } from './mergeEntitlements.js'
import { getTeamPlanContext } from './resolveTeamPlan.js'

export class PlanLimitError extends Error {
  constructor({ feature, message, used, limit, planId, planName }) {
    super(message)
    this.name = 'PlanLimitError'
    this.code = 'PLAN_LIMIT'
    this.feature = feature
    this.used = used
    this.limit = limit
    this.planId = planId
    this.planName = planName
  }
}

function limitMessage({ feature, used, limit, planName }) {
  const label = feature === 'solutions' ? 'solution' : feature
  const plural = limit === 1 ? label : `${label}s`
  return `Your ${planName} plan allows ${limit} ${plural}. You have ${used}. Upgrade to add more.`
}

/** Solutions only — accounts/facilities have unlimited adds; processing is FIFO-capped separately. */
export async function assertCanSaveSolutionCount(count, { teamId, planContext } = {}) {
  const plan = planContext || (await getTeamPlanContext(teamId))
  const limit = plan.limits?.solutions
  const used = count
  if (!canAddMore(0, used, limit)) {
    throw new PlanLimitError({
      feature: 'solutions',
      used,
      limit,
      planId: plan.planId,
      planName: plan.planName,
      message: limitMessage({
        feature: 'solutions',
        used,
        limit,
        planName: plan.planName,
      }),
    })
  }
  return plan
}

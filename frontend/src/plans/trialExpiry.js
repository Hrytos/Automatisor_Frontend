/** Trial clock applies only while the team is on plan_id = trial. */
export function getTrialStatus({ planId, trialEndsAt } = {}) {
  if (planId !== 'trial') {
    return { kind: 'not_applicable' }
  }
  if (!trialEndsAt) {
    return { kind: 'active', daysLeft: null, openEnded: true }
  }

  const endsMs = new Date(trialEndsAt).getTime()
  if (Number.isNaN(endsMs)) {
    return { kind: 'active', daysLeft: null, openEnded: true }
  }

  const nowMs = Date.now()
  if (endsMs <= nowMs) {
    return { kind: 'expired', endedAt: trialEndsAt }
  }

  const daysLeft = Math.max(1, Math.ceil((endsMs - nowMs) / 86_400_000))
  return { kind: 'active', daysLeft, openEnded: false, endsAt: trialEndsAt }
}

export function isTrialExpired(planContext) {
  return getTrialStatus(planContext).kind === 'expired'
}

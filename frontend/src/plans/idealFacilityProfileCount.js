export const IDEAL_FACILITY_PROFILE_LIMIT_KEY = 'user_ideal_facility_profiles'
export const ONBOARDING_IFP_SOURCE = 'onboarding'

export function isOnboardingIdealFacilityProfile(segment) {
  return segment?.metadata?.source === ONBOARDING_IFP_SOURCE
}

export function countUserIdealFacilityProfiles(segments) {
  return (segments || []).filter((segment) => !isOnboardingIdealFacilityProfile(segment)).length
}

export function idealFacilityProfileLimit(plan) {
  const raw = plan?.limits?.[IDEAL_FACILITY_PROFILE_LIMIT_KEY]
  if (raw == null || !Number.isFinite(Number(raw))) return null
  return Number(raw)
}

export function idealFacilityProfileLimitMessage(planName, limit) {
  return `Your ${planName} includes ${limit} ideal facility profiles besides the ones from setup.`
}

export function idealFacilityProfilesLeftLabel(remaining) {
  const n = Math.max(0, Number(remaining) || 0)
  return `IFP Left : ${n}`
}

/** Toast after the user saves a profile that counts toward the plan cap. */
export function idealFacilityProfileCreatedNotice(remaining) {
  const n = Math.max(0, Number(remaining) || 0)
  if (n === 0) return 'Ideal facility profile created. No IFP creations left.'
  if (n === 1) return 'Ideal facility profile created. 1 IFP creation left.'
  return `Ideal facility profile created. ${n} IFP creations left.`
}

/** Shown on Qualify whenever the plan has a finite profile cap. */
export function formatIdealFacilityProfileCapacity({ planName, used, limit }) {
  const name = planName || 'your plan'
  const remaining = Math.max(0, Number(limit) - Number(used))
  if (remaining === 0) return idealFacilityProfileLimitMessage(name, limit)
  const profiles = remaining === 1 ? 'ideal facility profile' : 'ideal facility profiles'
  return `${remaining} ${profiles} left on your ${name} (${used} of ${limit} used). Profiles from setup are not included.`
}

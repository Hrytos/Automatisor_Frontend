/**
 * First-login setup wizard gate (per team).
 *
 * onboarding_complete on automatisor_team — each workspace runs the wizard once.
 */

/** True when a verified user still owes setup on the active team. */
export function needsOnboarding(abmUser, teamOnboardingComplete) {
  if (!abmUser?.user_verified || !abmUser?.email_verified) return false
  return teamOnboardingComplete === false
}

/** Block onboarding + main app until automatisor_user.email_verified (approve alone is not enough). */
export function needsProductEmailVerified(session, abmUser) {
  return Boolean(session && abmUser && !abmUser.email_verified)
}

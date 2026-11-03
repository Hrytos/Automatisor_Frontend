// Where users land after a successful login. Must match a NavigationPanel item id.
export const POST_LOGIN_NAV_ID = 'qualify'

/** Access-pending tour (NavigationPanel). Removed when access_enabled. */
export const GETTING_STARTED_NAV_ID = 'getting-started'

/** Default nav after onboarding or login when product access is still pending. */
export function resolvePostAppNavId(abmUser, teamOnboardingComplete) {
  const teamDone = teamOnboardingComplete === true
  if (teamDone && abmUser && !abmUser.access_enabled) {
    return GETTING_STARTED_NAV_ID
  }
  return POST_LOGIN_NAV_ID
}

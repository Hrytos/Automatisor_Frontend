/**
 * First-login setup wizard gate (per user).
 *
 * onboarding_complete lives on automatisor_user — each person runs the wizard once,
 * even when multiple users share a team/org.
 */

/** True when a verified user still owes the setup wizard (before or after admin app approval). */
export function needsOnboarding(abmUser) {
  if (!abmUser?.user_verified || !abmUser?.email_verified) return false
  // Explicit false only — undefined/null (pre-migration) skips the wizard for existing users.
  return abmUser.onboarding_complete === false
}

/** Dev/preview: force wizard via ?setup=1 (still requires a signed-in session). */
export function isSetupPreview() {
  if (typeof window === 'undefined') return false
  return new URLSearchParams(window.location.search).get('setup') === '1'
}

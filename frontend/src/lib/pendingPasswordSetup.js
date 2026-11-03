const STORAGE_KEY = 'automatisor.pendingPasswordSetup'

/** Password + policies recorded at signup (self-serve); not legacy approve-then-set-password. */
export function isSelfServeSignupUser(user) {
  return Boolean(user?.signup_policies_ack)
}

/**
 * Legacy approved user who still needs invite/set-password flow.
 * Self-serve users finish via confirm-email + policy RPC — not this screen.
 */
export function needsFirstTimePasswordSetup(user) {
  if (!user?.access_enabled) return false
  if (isSelfServeSignupUser(user)) return false
  return !user.user_verified || !user.email_verified
}

/**
 * Session exists but user must choose a password (invite/recovery link or legacy DB gate).
 * @param {boolean} passwordRecoveryEvent — Supabase PASSWORD_RECOVERY (forgot password), not approval ?setPassword=1.
 */
export function shouldShowPasswordSetup({
  session,
  abmUser,
  passwordRecovery = false,
  passwordRecoveryEvent = false,
}) {
  if (!session) return false
  if (passwordRecoveryEvent) return true
  const sessionEmail = session.user?.email || ''
  const pendingFromApprovalLink = passwordRecovery || hasPendingPasswordSetup(sessionEmail)
  if (pendingFromApprovalLink && isSelfServeSignupUser(abmUser)) return false
  if (pendingFromApprovalLink) return true
  return needsFirstTimePasswordSetup(abmUser)
}

export function markPendingPasswordSetup(email) {
  if (typeof sessionStorage === 'undefined') return
  const normalized = String(email || '').trim().toLowerCase()
  if (!normalized) return
  sessionStorage.setItem(STORAGE_KEY, normalized)
}

export function hasPendingPasswordSetup(email) {
  if (typeof sessionStorage === 'undefined') return false
  const stored = sessionStorage.getItem(STORAGE_KEY)
  if (!stored) return false
  const normalized = String(email || '').trim().toLowerCase()
  if (!normalized) return true
  return stored === normalized
}

export function clearPendingPasswordSetup() {
  if (typeof sessionStorage === 'undefined') return
  sessionStorage.removeItem(STORAGE_KEY)
}

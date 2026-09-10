const STORAGE_KEY = 'automatisor.pendingPasswordSetup'

/** Approved user who has not finished first-time password + policy setup. */
export function needsFirstTimePasswordSetup(user) {
  if (!user?.access_enabled) return false
  return !user.user_verified || !user.email_verified
}

/** Session exists but user must choose a password (invite/recovery link or DB gate). */
export function shouldShowPasswordSetup({ session, abmUser, passwordRecovery = false }) {
  if (!session) return false
  const sessionEmail = session.user?.email || ''
  const pendingFromLink = passwordRecovery || hasPendingPasswordSetup(sessionEmail)
  return pendingFromLink || needsFirstTimePasswordSetup(abmUser)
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

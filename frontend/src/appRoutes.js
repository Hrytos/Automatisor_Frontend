/** Browser paths. The URL is the source of truth for which screen is open. */

export const PATH = {
  login: '/login',
  signup: '/signup',
  confirmEmail: '/confirm-email',
  resetPassword: '/reset-password',
  setup: '/setup',
  setupVideo: '/setup/video',
  selectWorkspace: '/select-workspace',
  trialExpired: '/trial-expired',
  qualify: '/qualify',
  discover: '/discover',
  accounts: '/accounts',
  people: '/people',
  settings: '/settings',
  profile: '/profile',
  gettingStarted: '/getting-started',
  users: '/users',
  prospect: '/prospect',
  facilities: '/facilities',
  automatisorAi: '/automatisor-ai',
}

const LEGACY_PROSPECT_PREFIX = '/prospect-2'

const AUTH_PATHS = new Set([PATH.login, PATH.signup, PATH.confirmEmail, PATH.resetPassword])

const NAV_TO_PATH = {
  'automatisor-ai': PATH.automatisorAi,
  qualify: PATH.qualify,
  discovery: PATH.discover,
  accounts: PATH.accounts,
  facilities: PATH.facilities,
  people: PATH.people,
  prospect: PATH.prospect,
  'getting-started': PATH.gettingStarted,
  settings: PATH.settings,
  profile: PATH.profile,
  requests: PATH.users,
}

export function normalizePath(pathname) {
  const path = String(pathname || '/')
  if (path.length > 1 && path.endsWith('/')) return path.slice(0, -1)
  return path || '/'
}

export function isAuthPath(pathname) {
  return AUTH_PATHS.has(normalizePath(pathname))
}

function isProspectPath(path) {
  return (
    path === PATH.prospect ||
    path.startsWith(`${PATH.prospect}/`) ||
    path === LEGACY_PROSPECT_PREFIX ||
    path.startsWith(`${LEGACY_PROSPECT_PREFIX}/`)
  )
}

export function navIdFromPathname(pathname) {
  const path = normalizePath(pathname)
  if (path === PATH.discover) return 'discovery'
  if (path === PATH.automatisorAi) return 'automatisor-ai'
  if (path === PATH.users) return 'requests'
  if (isProspectPath(path)) return 'prospect'
  if (path === PATH.facilities || path.startsWith(`${PATH.facilities}/`)) return 'facilities'
  if (path === PATH.gettingStarted) return 'getting-started'
  if (path === PATH.qualify) return 'qualify'
  if (path === PATH.accounts) return 'accounts'
  if (path === PATH.people) return 'people'
  if (path === PATH.settings) return 'settings'
  if (path === PATH.profile) return 'profile'
  return null
}

export function pathForNav(navId) {
  return NAV_TO_PATH[navId] || PATH.qualify
}

export function projectIdFromPathname(pathname) {
  const path = normalizePath(pathname)
  for (const prefix of [PATH.prospect, LEGACY_PROSPECT_PREFIX]) {
    const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const match = path.match(new RegExp(`^${escaped}/([^/]+)$`))
    if (match) return decodeURIComponent(match[1])
  }
  return null
}

/** Canonical `/prospect` URL for legacy `/prospect-2` bookmarks. */
export function legacyProspectRedirectPath(pathname) {
  const path = normalizePath(pathname)
  if (path === LEGACY_PROSPECT_PREFIX) return PATH.prospect
  if (path.startsWith(`${LEGACY_PROSPECT_PREFIX}/`)) {
    return `${PATH.prospect}${path.slice(LEGACY_PROSPECT_PREFIX.length)}`
  }
  return null
}

export function siteIdFromPathname(pathname) {
  const path = normalizePath(pathname)
  const match = path.match(/^\/facilities\/([^/]+)$/)
  return match ? decodeURIComponent(match[1]) : null
}

export function prospectPath(projectId) {
  if (!projectId) return PATH.prospect
  return `${PATH.prospect}/${encodeURIComponent(projectId)}`
}

export function facilityPath(siteId) {
  return `/facilities/${encodeURIComponent(siteId)}`
}

export function setupStepPath(step) {
  return `/setup/${step}`
}

/** Bare /setup, /setup/video, or /setup/1–4. Other /setup/* paths are not wizard routes. */
export function parseSetupLocation(pathname) {
  const path = normalizePath(pathname)
  if (path === PATH.setup) return { kind: 'bare' }
  if (path === PATH.setupVideo) return { kind: 'video' }
  const match = path.match(/^\/setup\/([1-4])$/)
  if (match) return { kind: 'step', step: Number(match[1]) }
  return null
}

export function isSetupPath(pathname) {
  const parsed = parseSetupLocation(pathname)
  return parsed?.kind === 'bare' || parsed?.kind === 'video' || parsed?.kind === 'step'
}

/** Path an auth step belongs on. Email entry stays on whichever auth path is open. */
export function pathForAuthStep(step) {
  switch (step) {
    case 'signin':
    case 'reset-sent':
      return PATH.login
    case 'details':
    case 'signup-password':
    case 'finish-auth-signup':
    case 'accept-policies':
    case 'signup-finishing':
      return PATH.signup
    case 'confirm-email':
      return PATH.confirmEmail
    case 'new-password':
      return PATH.resetPassword
    default:
      return null
  }
}

export function initialAuthStep(pathname, { passwordRecovery, emailVerificationRequired, policyCompletionOnly, signupPoliciesAckOnFile }) {
  if (passwordRecovery || normalizePath(pathname) === PATH.resetPassword) return 'new-password'
  if (emailVerificationRequired || normalizePath(pathname) === PATH.confirmEmail) return 'confirm-email'
  if (policyCompletionOnly && signupPoliciesAckOnFile) return 'signup-finishing'
  if (policyCompletionOnly) return 'accept-policies'
  return 'email'
}

/**
 * Where the current user must be, or null if `pathname` is already allowed.
 * Callers skip this while the session or user row is still loading.
 */
export function resolveRequiredPath({
  pathname,
  session,
  abmUser,
  abmUserLoading,
  authInProgress,
  showPasswordSetup,
  needsPolicyCompletion,
  needsEmailVerification,
  onboardingDue,
  tenancyState,
  planGate,
  accessPending,
}) {
  const path = normalizePath(pathname)
  if (session === undefined) return null
  if (session && abmUserLoading && !abmUser) return null

  if (showPasswordSetup) return path === PATH.resetPassword ? null : PATH.resetPassword
  // Email confirmation before policy. AuthPage uses the same order; the reverse
  // ping-pongs /confirm-email and /signup and cancels the verify request.
  if (needsEmailVerification) return path === PATH.confirmEmail ? null : PATH.confirmEmail
  if (needsPolicyCompletion) return path === PATH.signup ? null : PATH.signup

  // abmUser alone is enough to enter the app; React `session` can lag behind signInWithPassword.
  const loggedOut = !abmUser && !session
  const unverified = Boolean(abmUser && !abmUser.user_verified && !needsPolicyCompletion && !showPasswordSetup)
  if (authInProgress && isAuthPath(path)) return null
  if (loggedOut || unverified) {
    if (path === PATH.login || path === PATH.signup || path === PATH.confirmEmail) return null
    return PATH.login
  }

  if (onboardingDue) {
    if (path === PATH.profile || isSetupPath(path)) return null
    return PATH.setup
  }

  if (tenancyState === 'loading' || planGate === 'loading') return null
  if (tenancyState === 'org-select') return path === PATH.selectWorkspace ? null : PATH.selectWorkspace
  if (planGate === 'expired') return path === PATH.trialExpired ? null : PATH.trialExpired

  if (
    path === '/' ||
    isSetupPath(path) ||
    path === PATH.selectWorkspace ||
    path === PATH.trialExpired ||
    isAuthPath(path)
  ) {
    return accessPending ? PATH.gettingStarted : PATH.qualify
  }

  if (!navIdFromPathname(path)) return accessPending ? PATH.gettingStarted : PATH.qualify
  return null
}

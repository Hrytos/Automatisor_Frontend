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
  conversations: '/conversations',
  settings: '/settings',
  profile: '/profile',
  gettingStarted: '/getting-started',
  users: '/users',
  prospect: '/prospect',
  facilities: '/facilities',
  news: '/news',
  integrations: '/integrations',
}

const LEGACY_PROSPECT_PREFIX = '/prospect-2'

const AUTH_PATHS = new Set([PATH.login, PATH.signup])

const NAV_TO_PATH = {
  qualify: PATH.qualify,
  discovery: PATH.discover,
  accounts: PATH.accounts,
  facilities: PATH.facilities,
  people: PATH.people,
  conversations: PATH.conversations,
  news: PATH.news,
  prospect: PATH.prospect,
  'getting-started': PATH.gettingStarted,
  integrations: PATH.integrations,
  settings: PATH.settings,
  profile: PATH.profile,
  requests: PATH.users,
  integrations: PATH.integrations,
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
  if (path === PATH.users) return 'requests'
  if (isProspectPath(path)) return 'prospect'
  if (path === PATH.facilities || path.startsWith(`${PATH.facilities}/`)) return 'facilities'
  if (path === PATH.gettingStarted) return 'getting-started'
  if (path === PATH.qualify) return 'qualify'
  if (path === PATH.accounts) return 'accounts'
  if (path === PATH.people) return 'people'
  if (path === PATH.conversations) return 'conversations'
  if (path === PATH.news) return 'news'
  if (path === PATH.integrations) return 'integrations'
  if (path === PATH.settings) return 'settings'
  if (path === PATH.profile) return 'profile'
  if (path === PATH.integrations) return 'integrations'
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
    case 'details':
    case 'accept-policies':
    case 'signup-finishing':
      return PATH.signup
    case 'code':
      return PATH.login
    default:
      return null
  }
}

export function initialAuthStep(_pathname, { policyCompletionOnly, signupPoliciesAckOnFile }) {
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
  needsPolicyCompletion,
  onboardingDue,
  tenancyState,
  planGate,
  accessPending,
}) {
  const path = normalizePath(pathname)
  if (session === undefined) return null
  if (session && abmUserLoading && !abmUser) return null

  if (needsPolicyCompletion) return path === PATH.signup ? null : PATH.signup

  // abmUser alone is enough to enter the app; React `session` can lag behind verifyOtp.
  const loggedOut = !abmUser && !session
  const unverified = Boolean(abmUser && !abmUser.user_verified && !needsPolicyCompletion)
  if (authInProgress && isAuthPath(path)) return null
  if (loggedOut || unverified) {
    if (path === PATH.login || path === PATH.signup) return null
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

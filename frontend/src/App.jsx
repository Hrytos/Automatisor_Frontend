import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Alert, Button, Spin } from 'antd'
import NavigationPanel from './NavigationPanel.jsx'
import { CampaignListPage, CampaignDetailPage } from './features/prospect/index.js'
import FacilitiesPage from './FacilitiesPage.jsx'
import FacilityResearchPage from './FacilityResearchPage.jsx'
// import AskAutomatisorPage from './AskAutomatisorPage.jsx'
import DiscoverPage from './DiscoverPage.jsx'

const GeoDiscoveryPage = lazy(() => import('./GeoDiscoveryPage.jsx'))
import AccountsPage from './AccountsPage.jsx'
import PeoplePage from './PeoplePage.jsx'
import ProfilePage from './ProfilePage.jsx'
import SettingsPage from './SettingsPage.jsx'
import AuthPage from './AuthPage.jsx'
import OrgSelectPage from './OrgSelectPage.jsx'
import AccessPendingBanner from './AccessPendingBanner.jsx'
import TrialExpiredPage from './TrialExpiredPage.jsx'
import SignupRequestsPage from './SignupRequestsPage.jsx'
import SetupWizardScreen from './SetupWizardScreen.jsx'
import SharedAskChat from './SharedAskChat.jsx'
import TeamInviteSwitchModal from './TeamInviteSwitchModal.jsx'
import { listFacilitiesDirectory } from './api/facilities.js'
import { getSession, onAuthStateChange, signOut } from './api/auth.js'
import { supabase, supabaseConfigError } from './lib/supabaseClient.js'
import { provisionSignupTeam } from './api/signup.js'
import {
  GETTING_STARTED_NAV_ID,
} from './authConfig.js'
import GettingStartedPage from './GettingStartedPage.jsx'
import { refreshCurrentAbmUser } from './lib/abmUser.js'
import { needsProductEmailVerified } from './lib/authGates.js'
import { needsOnboarding } from './lib/onboarding.js'
import { clearOnboardingDraft } from './lib/onboardingDraft.js'
import { fetchTeamOnboardingComplete, markTeamOnboardingComplete } from './lib/teamOnboarding.js'
import { clearTeamInviteToken, readInviteTokenForSession } from './lib/teamInvite.js'
import {
  clearPendingPasswordSetup,
  markPendingPasswordSetup,
  needsFirstTimePasswordSetup,
  shouldShowPasswordSetup,
} from './lib/pendingPasswordSetup.js'
import { consumePendingPasswordSetup } from './lib/supabaseClient.js'
import { isSuperAdmin } from './lib/superAdmin.js'
import { getSelectedWorkspace, clearSelectedWorkspace } from './lib/workspaceContext.js'
import { clearTeamIdCache, getTeamId } from './lib/teamId.js'
import {
  readRecentProspectCampaign,
  writeRecentProspectCampaign,
} from './lib/recentProspectCampaign.js'
import {
  PATH,
  facilityPath,
  isAuthPath,
  isSetupPath,
  navIdFromPathname,
  normalizePath,
  pathForNav,
  projectIdFromPathname,
  legacyProspectRedirectPath,
  prospectPath,
  resolveRequiredPath,
  siteIdFromPathname,
} from './appRoutes.js'
import { capture, identifyUser } from './lib/analytics.js'
import { reportError, setSentryUser } from './lib/sentry.js'
import { identifyCrispUser, openCrispChat } from './lib/crisp.js'
import { backfillQueuedPortfolioProcessing } from './plans/backfillProcessing.js'
import { getTeamPlanContext } from './plans/index.js'
import { clearTeamPlanContextCache } from './plans/resolveTeamPlan.js'
import { clearProcessingEligibilityCache } from './plans/processingEligibility.js'
import { subscribePortfolioChanged } from './lib/portfolioEvents.js'

function facilitySiteId(facility) {
  return String(facility?.siteId || facility?.facilityKey || '')
}

/** One in-flight setup per user. Strict Mode remounts share it instead of cancelling the result. */
const signupTeamProvisions = new Map()

function provisionSignupTeamOnce(userId, sessionEmail) {
  const existing = signupTeamProvisions.get(userId)
  if (existing) return existing
  const inviteToken = readInviteTokenForSession(sessionEmail)
  const promise = provisionSignupTeam(inviteToken ? { inviteToken } : {})
    .then((result) => {
      clearTeamIdCache()
      clearTeamPlanContextCache()
      if (result?.teamInviteRedeemed) clearTeamInviteToken()
      return result
    })
    .catch((err) => {
      signupTeamProvisions.delete(userId)
      throw err
    })
  signupTeamProvisions.set(userId, promise)
  return promise
}

/** Avoid replacing session state on background JWT refresh (tab focus) — that re-runs app bootstrap. */
function mergeAuthSession(prev, next, event) {
  if (prev === undefined) return next
  if (!next) return null
  if (event === 'TOKEN_REFRESHED') return prev
  // Fresh sign-in must update React session (new access_token) so user bootstrap re-runs.
  if (event === 'SIGNED_IN') return next
  const prevId = prev?.user?.id
  const nextId = next.user?.id
  if (prevId && prevId === nextId && event === 'INITIAL_SESSION') {
    if (prev.access_token === next.access_token) return prev
    return next
  }
  return next
}

function NavKeepAlive({ active, children, preventScroll = false }) {
  return (
    <div
      style={{
        display: active ? 'flex' : 'none',
        flexDirection: 'column',
        gap: preventScroll ? 8 : 16,
        flex: 1,
        minHeight: 0,
        overflowX: 'hidden',
        overflowY: active && !preventScroll ? 'auto' : 'hidden',
        overscrollBehavior: 'contain',
      }}
    >
      {children}
    </div>
  )
}

function App() {
  const location = useLocation()
  const navigate = useNavigate()
  const pathname = normalizePath(location.pathname)
  const searchParams = new URLSearchParams(location.search)
  const uuidParam = (key) => {
    const value = searchParams.get(key) || ''
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value) ? value : ''
  }
  const sharedChatId = uuidParam('chat')
  const activeNavId = navIdFromPathname(pathname) || 'qualify'
  const selectedCohortId = projectIdFromPathname(pathname)
  const routeSiteId = siteIdFromPathname(pathname)
  const legacyProspectRedirect = legacyProspectRedirectPath(pathname)

  const [accountsRefreshToken, setAccountsRefreshToken] = useState(0)
  const [prospectRefreshToken, setProspectRefreshToken] = useState(0)

  const routeSiteIdRef = useRef(routeSiteId)
  routeSiteIdRef.current = routeSiteId

  useEffect(() => {
    return subscribePortfolioChanged(() => {
      setAccountsRefreshToken((token) => token + 1)
      setProspectRefreshToken((token) => token + 1)
      getTeamId()
        .then((teamId) => setRecentProspectProjectId(readRecentProspectCampaign(teamId)))
        .catch(() => {})
      const openSiteId = routeSiteIdRef.current
      if (!openSiteId) return
      listFacilitiesDirectory()
        .then((rows) => {
          const stillThere = (rows || []).some((facility) => facilitySiteId(facility) === openSiteId)
          if (stillThere || routeSiteIdRef.current !== openSiteId) return
          loadedFacilitySiteRef.current = null
          setSelectedFacility(null)
          navigate(PATH.facilities, { replace: true })
        })
        .catch((err) => console.error('Failed to recheck open facility after portfolio change', err))
    })
  }, [navigate])
  const [recentProspectProjectId, setRecentProspectProjectId] = useState(null)
  const [qualifyInitialTab, setQualifyInitialTab] = useState('create')
  const [selectedFacility, setSelectedFacility] = useState(null)
  const [facilitiesFilter, setFacilitiesFilter] = useState(null)
  const [peopleFilter, setPeopleFilter] = useState(null)
  const [accountsFilter, setAccountsFilter] = useState(null)
  const [session, setSession] = useState(undefined)
  const [abmUser, setAbmUser] = useState(null)
  const [abmUserLoading, setAbmUserLoading] = useState(false)
  const [tenancyState, setTenancyState] = useState('loading')
  const [loginEmailHint, setLoginEmailHint] = useState('')
  const [authInProgress, setAuthInProgress] = useState(false)
  const [passwordRecovery, setPasswordRecovery] = useState(false)
  const [passwordRecoveryEvent, setPasswordRecoveryEvent] = useState(false)
  const [planGate, setPlanGate] = useState('idle')
  const [expiredPlanName, setExpiredPlanName] = useState('Free Trial')
  const loadedAbmAuthIdRef = useRef(null)
  const authInProgressRef = useRef(authInProgress)
  authInProgressRef.current = authInProgress
  const sessionRef = useRef(session)
  sessionRef.current = session
  const abmUserRef = useRef(abmUser)
  abmUserRef.current = abmUser
  const planGateKeyRef = useRef(null)
  const portfolioBackfillKeyRef = useRef(null)
  const signupProvisionDoneForUserRef = useRef(null)
  const [teamProvision, setTeamProvision] = useState({ status: 'idle', error: '' })
  const [teamProvisionAttempt, setTeamProvisionAttempt] = useState(0)
  const [teamOnboardingComplete, setTeamOnboardingComplete] = useState(null)
  const [activeTeamId, setActiveTeamId] = useState(null)
  const [workspaceGeneration, setWorkspaceGeneration] = useState(0)
  /** One-time default to Getting Started when access is pending (nav id is not persisted). */
  const accessPendingNavBootRef = useRef(false)
  const loadedFacilitySiteRef = useRef(null)

  useEffect(() => {
    let cancelled = false
    getSession()
      .then((s) => {
        if (!cancelled) setSession((prev) => mergeAuthSession(prev, s, 'INITIAL_SESSION'))
      })
      .catch(() => {
        if (!cancelled) setSession(null)
      })
    const enterPasswordSetupMode = (nextSession, { fromRecoveryEvent = false } = {}) => {
      consumePendingPasswordSetup()
      markPendingPasswordSetup(nextSession?.user?.email)
      setPasswordRecovery(true)
      setPasswordRecoveryEvent(fromRecoveryEvent)
    }

    const subscription = onAuthStateChange((s, event) => {
      if (event === 'PASSWORD_RECOVERY') {
        enterPasswordSetupMode(s, { fromRecoveryEvent: true })
      } else if (
        s &&
        (event === 'SIGNED_IN' || event === 'INITIAL_SESSION') &&
        consumePendingPasswordSetup()
      ) {
        enterPasswordSetupMode(s, { fromRecoveryEvent: false })
      }
      // Replacing an old session can emit SIGNED_OUT before SIGNED_IN; verify storage
      // before clearing React state (avoids login loop after successful token 200).
      if (event === 'SIGNED_OUT' && !s && supabase) {
        void supabase.auth.getUser().then(({ data: { user } }) => {
          if (cancelled) return
          if (user) {
            void getSession().then((still) => {
              if (cancelled) return
              if (still) setSession((prev) => mergeAuthSession(prev, still, 'SIGNED_IN'))
            })
            return
          }
          clearPendingPasswordSetup()
          setPasswordRecovery(false)
          setPasswordRecoveryEvent(false)
          setAbmUser(null)
          loadedAbmAuthIdRef.current = null
          setSession(null)
        })
        return
      }
      if (!s) {
        clearPendingPasswordSetup()
        setPasswordRecovery(false)
        setPasswordRecoveryEvent(false)
      }
      setSession((prev) => mergeAuthSession(prev, s, event))
    })
    return () => {
      cancelled = true
      subscription.unsubscribe()
    }
  }, [])

  useEffect(() => {
    if (!legacyProspectRedirect) return undefined
    navigate(legacyProspectRedirect, { replace: true })
    return undefined
  }, [legacyProspectRedirect, navigate])

  useEffect(() => {
    let cancelled = false
    getTeamId()
      .then((teamId) => {
        if (!cancelled) setRecentProspectProjectId(readRecentProspectCampaign(teamId))
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [prospectRefreshToken])

  useEffect(() => {
    if (!selectedCohortId || activeNavId !== 'prospect') return undefined
    const projectId = String(selectedCohortId)
    let cancelled = false
    getTeamId().then((teamId) => {
      if (cancelled) return
      writeRecentProspectCampaign(teamId, projectId)
      setRecentProspectProjectId(projectId)
    })
    return () => {
      cancelled = true
    }
  }, [selectedCohortId, activeNavId])

  useEffect(() => {
    if (!session) {
      if (!abmUserRef.current) {
        loadedAbmAuthIdRef.current = null
        setAbmUser(null)
        setAbmUserLoading(false)
        setTenancyState('loading')
      }
      return undefined
    }

    const authUserId = session.user?.id
    const loadAccessToken = session.access_token
    if (loadedAbmAuthIdRef.current === authUserId && abmUser) {
      return undefined
    }

    let cancelled = false
    setAbmUserLoading(true)
    refreshCurrentAbmUser()
      .then((user) => {
        if (cancelled) return
        if (sessionRef.current?.access_token !== loadAccessToken) return
        if (!user && !authInProgressRef.current) {
          // Signed in, but this login has no Automatisor user (for example the account was
          // deleted while the browser still held its session). Nothing in the app can load,
          // so end the stale session and return to the sign-in screen.
          console.warn('[app] Signed-in login has no Automatisor user; signing out.')
          signOut({ scope: 'local' }).catch((err) => console.error('Failed to sign out', err))
          return
        }
        loadedAbmAuthIdRef.current = authUserId
        setAbmUser(user)
      })
      .catch((err) => {
        console.error('Failed to load user', err)
        if (cancelled) return
        if (sessionRef.current?.access_token !== loadAccessToken) return
        setAbmUser(null)
      })
      .finally(() => {
        if (!cancelled) setAbmUserLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [session])

  useEffect(() => {
    if (
      session &&
      abmUser?.signup_policies_ack &&
      passwordRecovery &&
      !passwordRecoveryEvent
    ) {
      clearPendingPasswordSetup()
      setPasswordRecovery(false)
    }
  }, [session, abmUser?.signup_policies_ack, passwordRecovery, passwordRecoveryEvent])

  useEffect(() => {
    if (!session) {
      signupProvisionDoneForUserRef.current = null
      setTeamProvision({ status: 'idle', error: '' })
      return undefined
    }
    if (!abmUser?.email_verified || !abmUser?.user_verified || !abmUser?.user_id) {
      return undefined
    }

    const uid = abmUser.user_id
    const sessionEmail = session?.user?.email || abmUser.email
    if (signupProvisionDoneForUserRef.current === uid) {
      return undefined
    }

    let cancelled = false
    setTeamProvision({ status: 'loading', error: '' })
    provisionSignupTeamOnce(uid, sessionEmail)
      .then(() => {
        if (cancelled || signupProvisionDoneForUserRef.current === uid) return
        signupProvisionDoneForUserRef.current = uid
        setTeamProvision({ status: 'ready', error: '' })
        setTeamOnboardingComplete(null)
        setWorkspaceGeneration((generation) => generation + 1)
      })
      .catch((err) => {
        if (!cancelled) {
          console.warn('[app] provision signup team:', err.message)
          setTeamProvision({ status: 'error', error: err.message || 'Failed to set up your workspace.' })
        }
      })
    return () => {
      cancelled = true
    }
  }, [session, abmUser?.email_verified, abmUser?.user_verified, abmUser?.user_id, teamProvisionAttempt])

  useEffect(() => {
    if (!session || !abmUser?.user_verified) {
      if (!session) setTenancyState('loading')
      return undefined
    }

    let cancelled = false
    ;(async () => {
      try {
        // Onboarding and access-pending screens do not require access_enabled or org pick.
        if (!abmUser.access_enabled) {
          if (!cancelled) setTenancyState('ready')
          return
        }
        if (!isSuperAdmin(abmUser.user_id)) {
          if (!cancelled) setTenancyState('ready')
          return
        }
        if (getSelectedWorkspace()?.teamId) {
          if (!cancelled) setTenancyState('ready')
          return
        }
        if (!cancelled) setTenancyState('org-select')
      } catch (err) {
        console.error('Failed to resolve tenancy', err)
        if (!cancelled) setTenancyState('ready')
      }
    })()

    return () => {
      cancelled = true
    }
  }, [session, abmUser])

  useEffect(() => {
    if (!session || !abmUser?.user_verified || tenancyState !== 'ready') {
      setTeamOnboardingComplete(null)
      setActiveTeamId(null)
      return undefined
    }

    let cancelled = false
    ;(async () => {
      try {
        const teamId = await getTeamId()
        if (cancelled) return
        setActiveTeamId(teamId)
        const complete = await fetchTeamOnboardingComplete(teamId)
        if (!cancelled) setTeamOnboardingComplete(complete)
      } catch (err) {
        console.error('[app] Failed to load team onboarding state', err)
        if (!cancelled) setTeamOnboardingComplete(null)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [session, abmUser?.user_verified, tenancyState, workspaceGeneration])

  useEffect(() => {
    if (!session || !abmUser?.user_verified || !abmUser.access_enabled) {
      planGateKeyRef.current = null
      setPlanGate('idle')
      return undefined
    }
    if (tenancyState !== 'ready') {
      planGateKeyRef.current = null
      setPlanGate('idle')
      return undefined
    }

    const workspaceTeamId = getSelectedWorkspace()?.teamId ?? ''
    const planGateKey = `${session.user.id}:${workspaceTeamId}`
    if (planGateKeyRef.current === planGateKey) {
      return undefined
    }

    let cancelled = false
    setPlanGate('loading')
    getTeamPlanContext()
      .then((ctx) => {
        if (cancelled) return
        if (ctx.trialStatus?.kind === 'expired') {
          setExpiredPlanName(ctx.planName || 'Free Trial')
          planGateKeyRef.current = planGateKey
          setPlanGate('expired')
          return
        }
        planGateKeyRef.current = planGateKey
        setPlanGate('ok')
        if (
          teamOnboardingComplete === true &&
          portfolioBackfillKeyRef.current !== planGateKey
        ) {
          portfolioBackfillKeyRef.current = planGateKey
          backfillQueuedPortfolioProcessing(ctx.teamId).catch((err) => {
            console.error('[app] Processing backfill failed', err)
            reportError(err, { area: 'plan.backfill' })
          })
        }
      })
      .catch((err) => {
        console.error('[app] Failed to resolve plan gate', err)
        reportError(err, { area: 'plan.gate' })
        if (!cancelled) setPlanGate('ok')
      })

    return () => {
      cancelled = true
    }
  }, [session, abmUser, tenancyState, teamOnboardingComplete])

  useEffect(() => {
    if (!abmUser?.user_id || !abmUser.email_verified) return undefined
    let cancelled = false
    ;(async () => {
      let teamId
      try {
        teamId = await getTeamId()
      } catch {
        teamId = undefined
      }
      if (cancelled) return
      const workspace = getSelectedWorkspace()
      const identifyExtras = {
        team_id: teamId,
        team_onboarding_complete: teamOnboardingComplete,
        is_super_admin: isSuperAdmin(abmUser.user_id),
        workspace_org_id: workspace?.orgId || abmUser.org_id,
        impersonating: Boolean(workspace?.orgId && workspace.orgId !== abmUser.org_id),
      }
      identifyUser(abmUser, identifyExtras)
      setSentryUser({
        userId: abmUser.user_id,
        teamId: identifyExtras.team_id,
        orgId: identifyExtras.workspace_org_id,
        isSuperAdmin: identifyExtras.is_super_admin,
      })
      identifyCrispUser(abmUser, identifyExtras)
    })()
    return () => {
      cancelled = true
    }
  }, [abmUser, tenancyState, teamOnboardingComplete])

  useEffect(() => {
    if (!routeSiteId) {
      loadedFacilitySiteRef.current = null
      setSelectedFacility(null)
      return undefined
    }
    if (!session || !abmUser?.user_verified) return undefined
    if (loadedFacilitySiteRef.current === routeSiteId) return undefined

    let cancelled = false
    listFacilitiesDirectory()
      .then((rows) => {
        if (cancelled) return
        const row = (rows || []).find((facility) => facilitySiteId(facility) === routeSiteId)
        if (!row) {
          navigate(PATH.facilities, { replace: true })
          return
        }
        loadedFacilitySiteRef.current = routeSiteId
        setSelectedFacility(row)
      })
      .catch((err) => {
        console.error('Failed to open facility from URL', err)
        if (!cancelled) navigate(PATH.facilities, { replace: true })
      })
    return () => {
      cancelled = true
    }
  }, [routeSiteId, navigate, session, abmUser?.user_verified])

  useEffect(() => {
    if (
      !session ||
      !abmUser?.user_verified ||
      abmUser.access_enabled ||
      needsOnboarding(abmUser, teamOnboardingComplete)
    ) {
      return undefined
    }
    const poll = () => {
      refreshCurrentAbmUser()
        .then((user) => {
          if (!user?.access_enabled) return
          setAbmUser(user)
        })
        .catch(() => {})
    }
    poll()
    const id = window.setInterval(poll, 20000)
    return () => window.clearInterval(id)
  }, [
    session,
    abmUser?.user_id,
    abmUser?.user_verified,
    abmUser?.access_enabled,
    teamOnboardingComplete,
  ])

  useEffect(() => {
    if (!session || !abmUser?.user_verified || abmUser.access_enabled) {
      accessPendingNavBootRef.current = false
      return
    }
    if (needsOnboarding(abmUser, teamOnboardingComplete)) return
    if (isAuthPath(pathname) || isSetupPath(pathname)) return
    if (accessPendingNavBootRef.current) return
    accessPendingNavBootRef.current = true
    if (activeNavId === GETTING_STARTED_NAV_ID || activeNavId === 'profile') return
    navigate(PATH.gettingStarted, { replace: true })
  }, [
    session,
    abmUser?.user_id,
    abmUser?.user_verified,
    abmUser?.access_enabled,
    teamOnboardingComplete,
    activeNavId,
    pathname,
    navigate,
  ])

  useEffect(() => {
    if (abmUser?.access_enabled && activeNavId === GETTING_STARTED_NAV_ID) {
      navigate(PATH.qualify, { replace: true })
    }
  }, [abmUser?.access_enabled, activeNavId, navigate])

  const handleAuthenticated = (user, authSession) => {
    if (authSession) {
      setSession(authSession)
      sessionRef.current = authSession
    }
    if (user) {
      setAbmUser(user)
      loadedAbmAuthIdRef.current =
        authSession?.user?.id ?? sessionRef.current?.user?.id ?? loadedAbmAuthIdRef.current
    }
    setLoginEmailHint('')
    setAuthInProgress(false)
    setPasswordRecovery(false)
    setPasswordRecoveryEvent(false)
    clearPendingPasswordSetup()
    capture('user logged in')
  }

  const handleWorkspaceSelected = () => {
    planGateKeyRef.current = null
    portfolioBackfillKeyRef.current = null
    setTenancyState('ready')
    setTeamOnboardingComplete(null)
    setActiveTeamId(null)
    setWorkspaceGeneration((generation) => generation + 1)
  }

  const handleOnboardingComplete = async () => {
    try {
      const teamId = activeTeamId || (await getTeamId())
      await markTeamOnboardingComplete(teamId)
      setTeamOnboardingComplete(true)
      clearOnboardingDraft(teamId)
      if (abmUser?.user_id) clearOnboardingDraft(abmUser.user_id)
      clearProcessingEligibilityCache()
      setQualifyInitialTab('segments')
      capture('onboarding complete', { team_id: teamId })
      backfillQueuedPortfolioProcessing(teamId).catch((err) =>
        console.error('[app] Processing backfill after onboarding failed', err),
      )
    } catch (err) {
      console.error('Failed to complete onboarding', err)
      throw err
    }
  }

  const handleSwitchOrg = () => {
    capture('workspace switched')
    clearSelectedWorkspace()
    clearTeamIdCache()
    planGateKeyRef.current = null
    portfolioBackfillKeyRef.current = null
    setTenancyState('org-select')
  }

  const handleNavChange = (id) => {
    if (id === 'facilities') {
      loadedFacilitySiteRef.current = null
      setSelectedFacility(null)
      setFacilitiesFilter(null)
    }
    if (id === 'people') setPeopleFilter(null)
    if (id === 'accounts') setAccountsFilter(null)
    navigate(pathForNav(id))
  }

  const handleOpenFacilitiesForSegment = (accountName, segment) => {
    loadedFacilitySiteRef.current = null
    setSelectedFacility(null)
    setFacilitiesFilter({ accountName, segment })
    navigate(PATH.facilities)
  }

  const handleOpenPeopleForAccount = (accountName) => {
    setPeopleFilter({ accountName })
    navigate(PATH.people)
  }

  const handleOpenAccountsForSegment = (segment) => {
    setAccountsFilter({ segment })
    navigate(PATH.accounts)
  }

  const handleOpenFacilitiesForSegmentOnly = (segment) => handleOpenFacilitiesForSegment(undefined, segment)

  const handleOpenFacilityResearch = (facility) => {
    const siteId = facilitySiteId(facility)
    if (!siteId) return
    loadedFacilitySiteRef.current = siteId
    setSelectedFacility(facility)
    setFacilitiesFilter(null)
    navigate(facilityPath(siteId))
  }

  const handleOpenCohort = (projectId) => {
    setAccountsRefreshToken((t) => t + 1)
    setProspectRefreshToken((t) => t + 1)
    const id = String(projectId)
    setRecentProspectProjectId(id)
    getTeamId()
      .then((teamId) => writeRecentProspectCampaign(teamId, id))
      .catch(() => {})
    capture('cohort opened', { project_id: projectId })
    navigate(prospectPath(projectId))
  }

  const showProspectList = activeNavId === 'prospect' && !selectedCohortId
  const showProspectDetail = activeNavId === 'prospect' && Boolean(selectedCohortId)

  const sessionEmail = session?.user?.email || ''
  const authEmailConfirmed = Boolean(session?.user?.email_confirmed_at)
  const incompleteFirstTimeSetup = needsFirstTimePasswordSetup(abmUser)
  const showPasswordSetup = shouldShowPasswordSetup({
    session,
    abmUser,
    passwordRecovery,
    passwordRecoveryEvent,
  })
  const needsPolicyCompletion = Boolean(
    session &&
      abmUser &&
      authEmailConfirmed &&
      !abmUser.user_verified &&
      !incompleteFirstTimeSetup,
  )
  const needsEmailVerificationForProduct = needsProductEmailVerified(session, abmUser)
  const teamOnboardingLoading = Boolean(
    session && abmUser?.user_verified && tenancyState === 'ready' && teamOnboardingComplete === null,
  )
  const onboardingDue =
    !teamOnboardingLoading && needsOnboarding(abmUser, teamOnboardingComplete)
  const accessPending = Boolean(
    session && abmUser?.user_verified && !abmUser.access_enabled && !onboardingDue,
  )
  // Profile stays interactive while access is pending (Log out lives there; banner also has Sign out).
  const accessShellLocked =
    accessPending && activeNavId !== 'profile' && activeNavId !== GETTING_STARTED_NAV_ID

  const superAdmin = isSuperAdmin(abmUser?.user_id)
  const routingPlanGate = planGate === 'expired' && superAdmin ? 'ok' : planGate

  const requiredPath = resolveRequiredPath({
    pathname,
    session,
    abmUser,
    abmUserLoading,
    authInProgress,
    showPasswordSetup,
    needsPolicyCompletion,
    needsEmailVerification: needsEmailVerificationForProduct,
    onboardingDue,
    tenancyState,
    planGate: routingPlanGate,
    accessPending,
  })

  useEffect(() => {
    if (!requiredPath || requiredPath === pathname) return
    const current = new URLSearchParams(location.search)
    const kept = new URLSearchParams()
    const chat = current.get('chat') || ''
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(chat)) {
      kept.set('chat', chat)
    }
    // Team invite links carry a long hex token; keep it so a signed-in user can confirm the switch.
    const invite = current.get('invite') || ''
    if (/^[0-9a-f]{32,200}$/i.test(invite)) kept.set('invite', invite)
    const search = kept.toString()
    navigate(
      { pathname: requiredPath, search: search ? `?${search}` : '' },
      { replace: true },
    )
  }, [requiredPath, pathname, navigate, location.search])

  if (supabaseConfigError) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh', padding: 24 }}>
        <Alert type="error" showIcon title="Supabase is not configured" description={supabaseConfigError} />
      </div>
    )
  }

  if (session === undefined || (session && abmUserLoading && !abmUser)) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh' }}>
        <Spin />
      </div>
    )
  }

  if (requiredPath && requiredPath !== pathname) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh' }}>
        <Spin />
      </div>
    )
  }

  if (isAuthPath(pathname)) {
    return (
      <AuthPage
        passwordRecovery={showPasswordSetup}
        policyCompletionOnly={needsPolicyCompletion}
        signupPoliciesAckOnFile={Boolean(abmUser?.signup_policies_ack)}
        emailVerificationRequired={needsEmailVerificationForProduct}
        accessApproved={Boolean(abmUser?.access_enabled)}
        authEmailConfirmed={authEmailConfirmed}
        initialEmail={sessionEmail || loginEmailHint || abmUser?.email || ''}
        onAuthInProgressChange={setAuthInProgress}
        onAuthenticated={handleAuthenticated}
      />
    )
  }

  if (tenancyState === 'loading') {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh' }}>
        <Spin />
      </div>
    )
  }

  if (tenancyState === 'org-select') {
    return <OrgSelectPage onSelected={handleWorkspaceSelected} />
  }

  if (teamOnboardingLoading) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh' }}>
        <Spin />
      </div>
    )
  }

  if (onboardingDue) {
    if (teamProvision.status !== 'ready') {
      return (
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh', padding: 24 }}>
          {teamProvision.status === 'error' ? (
            <Alert
              type="error"
              showIcon
              message="Could not set up your workspace"
              description={
                <div>
                  <div>{teamProvision.error}</div>
                  <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                    <Button
                      type="primary"
                      onClick={() => {
                        if (abmUser?.user_id) {
                          signupTeamProvisions.delete(abmUser.user_id)
                          signupProvisionDoneForUserRef.current = null
                        }
                        setTeamProvisionAttempt((attempt) => attempt + 1)
                      }}
                    >
                      Try again
                    </Button>
                    <Button onClick={() => signOut().catch((err) => console.error('Failed to sign out', err))}>
                      Sign out
                    </Button>
                  </div>
                </div>
              }
            />
          ) : (
            <Spin />
          )}
        </div>
      )
    }
    return (
      <SetupWizardScreen
        teamId={activeTeamId}
        legacyUserId={abmUser?.user_id}
        firstName={abmUser?.first_name || abmUser?.full_name?.split(' ')[0] || 'there'}
        onComplete={handleOnboardingComplete}
        view={pathname === PATH.profile ? 'profile' : 'wizard'}
        onOpenProfile={() => navigate(PATH.profile)}
      />
    )
  }

  if (planGate === 'loading') {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh' }}>
        <Spin />
      </div>
    )
  }

  if (planGate === 'expired' && !superAdmin) {
    return <TrialExpiredPage email={abmUser.email} planName={expiredPlanName} />
  }

  return (
    <div className="app-layout">
      <NavigationPanel
        activeNavId={activeNavId}
        onNavChange={handleNavChange}
        onSupportClick={() => {
          if (openCrispChat()) capture('support_opened')
        }}
        showGettingStarted={accessPending}
        activeChatId={sharedChatId}
        onOpenChat={(chatId) => {
          const params = new URLSearchParams(location.search)
          params.set('chat', chatId)
          navigate({ pathname: location.pathname, search: `?${params.toString()}` })
        }}
      />
      {sharedChatId ? (
        <SharedAskChat
          sessionId={sharedChatId}
          onClose={() => {
            const params = new URLSearchParams(location.search)
            params.delete('chat')
            const search = params.toString()
            navigate({ pathname: location.pathname, search: search ? `?${search}` : '' }, { replace: true })
          }}
        />
      ) : null}
      <TeamInviteSwitchModal sessionEmail={sessionEmail} />
      <div
        className={[
          'app-shell',
          activeNavId === GETTING_STARTED_NAV_ID ? 'app-shell-getting-started' : null,
        ]
          .filter(Boolean)
          .join(' ')}
      >
        {accessPending ? <AccessPendingBanner email={abmUser.email} /> : null}
        <div
          className={[
            'app-shell-main',
            accessShellLocked ? 'app-shell-access-locked' : null,
          ]
            .filter(Boolean)
            .join(' ')}
        >
        <NavKeepAlive active={activeNavId === GETTING_STARTED_NAV_ID} preventScroll>
          <GettingStartedPage />
        </NavKeepAlive>
        <NavKeepAlive active={activeNavId === 'qualify'}>
          <DiscoverPage
            initialActiveTab={qualifyInitialTab}
            onOpenAccountsForSegment={handleOpenAccountsForSegment}
            onOpenFacilitiesForSegment={handleOpenFacilitiesForSegmentOnly}
            onOpenCohort={handleOpenCohort}
          />
        </NavKeepAlive>
        <NavKeepAlive active={activeNavId === 'discovery'}>
          <Suspense
            fallback={
              <div style={{ display: 'flex', justifyContent: 'center', padding: 48 }}>
                <Spin />
              </div>
            }
          >
            <GeoDiscoveryPage isActive={activeNavId === 'discovery'} />
          </Suspense>
        </NavKeepAlive>
        <NavKeepAlive active={activeNavId === 'accounts'}>
          <AccountsPage
            isActive={activeNavId === 'accounts'}
            onOpenFacilities={handleOpenFacilitiesForSegment}
            onOpenPeople={handleOpenPeopleForAccount}
            onOpenFacilityResearch={handleOpenFacilityResearch}
            filter={accountsFilter}
            onClearFilter={() => setAccountsFilter(null)}
          />
        </NavKeepAlive>
        <NavKeepAlive active={activeNavId === 'people'}>
          <PeoplePage filter={peopleFilter} onClearFilter={() => setPeopleFilter(null)} />
        </NavKeepAlive>
        <NavKeepAlive active={activeNavId === 'profile'}>
          <ProfilePage onSwitchOrg={handleSwitchOrg} onOpenRequests={() => navigate(PATH.users)} />
        </NavKeepAlive>
        <NavKeepAlive active={activeNavId === 'requests'}>
          <SignupRequestsPage isActive={activeNavId === 'requests'} />
        </NavKeepAlive>
        <NavKeepAlive active={activeNavId === 'settings'}>
          <SettingsPage />
        </NavKeepAlive>
        <NavKeepAlive active={showProspectList}>
          <CampaignListPage
            onOpenCohort={handleOpenCohort}
            isActive={showProspectList}
            refreshToken={prospectRefreshToken}
            recentProjectId={recentProspectProjectId}
          />
        </NavKeepAlive>
        <NavKeepAlive active={activeNavId === 'facilities' && !routeSiteId}>
          <FacilitiesPage
            isActive={activeNavId === 'facilities' && !routeSiteId}
            onOpenFacility={handleOpenFacilityResearch}
            filter={facilitiesFilter}
            onClearFilter={() => setFacilitiesFilter(null)}
          />
        </NavKeepAlive>
        <NavKeepAlive active={activeNavId === 'facilities' && Boolean(routeSiteId)}>
          {selectedFacility ? (
            <FacilityResearchPage
              accountId={selectedFacility.accountId}
              accountName={selectedFacility.account?.name || ''}
              address={selectedFacility.address}
              siteId={facilitySiteId(selectedFacility)}
              onBackToFacilities={(accountName) => {
                loadedFacilitySiteRef.current = null
                setSelectedFacility(null)
                if (accountName) setFacilitiesFilter({ accountName })
                navigate(PATH.facilities)
              }}
            />
          ) : (
            <div style={{ display: 'flex', justifyContent: 'center', padding: 48 }}>
              <Spin />
            </div>
          )}
        </NavKeepAlive>
        <NavKeepAlive active={showProspectDetail}>
          <CampaignDetailPage
            projectId={selectedCohortId}
            refreshToken={prospectRefreshToken}
            accountsRefreshToken={accountsRefreshToken}
            onAccountsRefresh={() => setAccountsRefreshToken((t) => t + 1)}
            onOpenFacilityResearch={handleOpenFacilityResearch}
            isActive={showProspectDetail}
            onCohortArchived={() => {
              setProspectRefreshToken((t) => t + 1)
              navigate(PATH.prospect)
            }}
          />
        </NavKeepAlive>
        </div>
      </div>
    </div>
  )
}

export default App

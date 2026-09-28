import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Alert, Breadcrumb, Button, Spin } from 'antd'
import { ExclamationCircleOutlined, LoadingOutlined } from '@ant-design/icons'
import { brandNavy } from './tagStyles.js'
import AccountsTable from './AccountsTable.jsx'
import CampaignCard from './CampaignCard.jsx'
import NavigationPanel from './NavigationPanel.jsx'
import ProspectPage from './ProspectPage.jsx'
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
import { listFacilitiesDirectory } from './api/facilities.js'
import { getSession, onAuthStateChange, signOut } from './api/auth.js'
import { getProject } from './api/projects.js'
import {
  getCohortHeaderContext,
  indexCampaignsByAccountId,
  listCampaignsForProject,
  summarizeCohortCampaigns,
} from './api/campaigns.js'
import {
  hasAnyFailedCampaign,
  isAnyCampaignJobBusy,
  mergeCampaignMetadata,
} from './lib/campaignBuilderState.js'
import {
  getCampaignBuilderSnapshot,
  reconcileAllCampaignBuilderStates,
  setCampaignBuilderSnapshot,
  subscribeCampaignBuilder,
} from './services/campaignBuilder.js'
import { provisionSignupTeam } from './api/signup.js'
import {
  GETTING_STARTED_NAV_ID,
} from './authConfig.js'
import GettingStartedPage from './GettingStartedPage.jsx'
import { markOnboardingComplete, refreshCurrentAbmUser } from './lib/abmUser.js'
import { needsProductEmailVerified } from './lib/authGates.js'
import { needsOnboarding } from './lib/onboarding.js'
import { clearOnboardingDraft } from './lib/onboardingDraft.js'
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
  PATH,
  facilityPath,
  isAuthPath,
  isSetupPath,
  navIdFromPathname,
  normalizePath,
  pathForNav,
  projectIdFromPathname,
  prospectPath,
  resolveRequiredPath,
  siteIdFromPathname,
} from './appRoutes.js'
import { capture, identifyUser } from './lib/analytics.js'
import { identifyCrispUser, openCrispChat } from './lib/crisp.js'
import TrialPlanBanner from './TrialPlanBanner.jsx'
import { backfillQueuedPortfolioProcessing } from './plans/backfillProcessing.js'
import { getTeamPlanContext } from './plans/index.js'

function facilitySiteId(facility) {
  return String(facility?.siteId || facility?.facilityKey || '')
}

/** One in-flight setup per user. Strict Mode remounts share it instead of cancelling the result. */
const signupTeamProvisions = new Map()

function provisionSignupTeamOnce(userId) {
  const existing = signupTeamProvisions.get(userId)
  if (existing) return existing
  const promise = provisionSignupTeam()
    .then((result) => {
      clearTeamIdCache()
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
  const prevId = prev?.user?.id
  const nextId = next.user?.id
  if (prevId && prevId === nextId && (event === 'SIGNED_IN' || event === 'INITIAL_SESSION')) {
    return prev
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
  const activeNavId = navIdFromPathname(pathname) || 'qualify'
  const selectedCohortId = projectIdFromPathname(pathname)
  const routeSiteId = siteIdFromPathname(pathname)

  const [accountsRefreshToken, setAccountsRefreshToken] = useState(0)
  const [prospectRefreshToken, setProspectRefreshToken] = useState(0)
  const [cohortDetailRefreshToken, setCohortDetailRefreshToken] = useState(0)
  const [qualifyInitialTab, setQualifyInitialTab] = useState('create')
  const [selectedCohort, setSelectedCohort] = useState(null)
  const [selectedCampaign, setSelectedCampaign] = useState(null)
  const [cohortHeaderContext, setCohortHeaderContext] = useState(null)
  const [campaignsByAccountId, setCampaignsByAccountId] = useState({})
  const [cohortLoading, setCohortLoading] = useState(false)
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
  const planGateKeyRef = useRef(null)
  const [teamProvision, setTeamProvision] = useState({ status: 'idle', error: '' })
  const [teamProvisionAttempt, setTeamProvisionAttempt] = useState(0)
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
    if (!selectedCohortId) {
      setSelectedCohort(null)
      setSelectedCampaign(null)
      setCohortHeaderContext(null)
      setCampaignsByAccountId({})
      return
    }
    let cancelled = false
    setCohortLoading(true)
    Promise.all([getProject(selectedCohortId), getCohortHeaderContext(selectedCohortId)])
      .then(async ([project, headerContext]) => {
        if (cancelled) return
        setSelectedCohort(project)
        setCohortHeaderContext(headerContext)
        await reconcileAllCampaignBuilderStates(selectedCohortId)
        const campaigns = await listCampaignsForProject(selectedCohortId)
        if (cancelled) return
        for (const row of campaigns) {
          const accountId = mergeCampaignMetadata(row.metadata, {}).builder.contextAccountId
          if (accountId) setCampaignBuilderSnapshot(selectedCohortId, accountId, row, { silent: true })
        }
        setCampaignsByAccountId(indexCampaignsByAccountId(campaigns))
        setSelectedCampaign(
          summarizeCohortCampaigns(campaigns, {
            projectName: project?.name,
            cohortContext: headerContext,
          }),
        )
      })
      .catch((err) => {
        console.error('Failed to load cohort', err)
        if (!cancelled) {
          setSelectedCohort(null)
          setSelectedCampaign(null)
          setCampaignsByAccountId({})
        }
      })
      .finally(() => {
        if (!cancelled) setCohortLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [selectedCohortId, cohortDetailRefreshToken])

  // Mirror in-memory builder snapshots into React state (no network).
  useEffect(() => {
    if (!selectedCohortId) return undefined

    const unsub = subscribeCampaignBuilder(() => {
      setCampaignsByAccountId((prev) => {
        const next = { ...prev }
        let changed = false
        for (const id of Object.keys(prev)) {
          const snap = getCampaignBuilderSnapshot(selectedCohortId, id)
          if (snap && snap !== prev[id]) {
            next[id] = snap
            changed = true
          }
        }
        if (changed) {
          setSelectedCampaign(
            summarizeCohortCampaigns(Object.values(next), {
              projectName: selectedCohort?.name,
              cohortContext: cohortHeaderContext,
            }),
          )
        }
        return changed ? next : prev
      })
    })

    return unsub
  }, [selectedCohortId, selectedCohort?.name, cohortHeaderContext])

  // Poll server only while a campaign job is running (3s interval).
  const anyCampaignBusy = isAnyCampaignJobBusy(Object.values(campaignsByAccountId))
  useEffect(() => {
    if (!selectedCohortId || !anyCampaignBusy) return undefined

    let cancelled = false
    const refreshFromServer = async () => {
      const campaigns = await listCampaignsForProject(selectedCohortId)
      if (cancelled) return campaigns
      const byAccount = indexCampaignsByAccountId(campaigns)
      setCampaignsByAccountId(byAccount)
      setSelectedCampaign(
        summarizeCohortCampaigns(campaigns, {
          projectName: selectedCohort?.name,
          cohortContext: cohortHeaderContext,
        }),
      )
      for (const [accountId, row] of Object.entries(byAccount)) {
        setCampaignBuilderSnapshot(selectedCohortId, accountId, row, { silent: true })
      }
      return campaigns
    }

    refreshFromServer().catch((err) => console.error('Failed to poll campaign builder', err))

    const intervalId = window.setInterval(() => {
      refreshFromServer()
        .then((campaigns) => {
          if (!cancelled && !isAnyCampaignJobBusy(campaigns)) {
            setAccountsRefreshToken((t) => t + 1)
          }
        })
        .catch((err) => console.error('Failed to poll campaign builder', err))
    }, 3000)

    return () => {
      cancelled = true
      window.clearInterval(intervalId)
    }
  }, [selectedCohortId, selectedCohort?.name, anyCampaignBusy, cohortHeaderContext])

  useEffect(() => {
    if (!session) {
      loadedAbmAuthIdRef.current = null
      setAbmUser(null)
      setAbmUserLoading(false)
      setTenancyState('loading')
      return undefined
    }

    const authUserId = session.user?.id
    if (loadedAbmAuthIdRef.current === authUserId && abmUser) {
      return undefined
    }

    let cancelled = false
    setAbmUserLoading(true)
    refreshCurrentAbmUser()
      .then((user) => {
        if (!cancelled) {
          loadedAbmAuthIdRef.current = authUserId
          setAbmUser(user)
        }
      })
      .catch((err) => {
        console.error('Failed to load user', err)
        if (!cancelled) setAbmUser(null)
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
      setTeamProvision({ status: 'idle', error: '' })
      return undefined
    }
    if (!abmUser?.email_verified || !abmUser?.user_verified || !abmUser?.user_id) {
      return undefined
    }

    const uid = abmUser.user_id
    let cancelled = false
    setTeamProvision({ status: 'loading', error: '' })
    provisionSignupTeamOnce(uid)
      .then(() => {
        if (!cancelled) setTeamProvision({ status: 'ready', error: '' })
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
        if (abmUser.onboarding_complete) {
          backfillQueuedPortfolioProcessing(ctx.teamId).catch((err) =>
            console.error('[app] Processing backfill failed', err),
          )
        }
      })
      .catch((err) => {
        console.error('[app] Failed to resolve plan gate', err)
        if (!cancelled) setPlanGate('ok')
      })

    return () => {
      cancelled = true
    }
  }, [session, abmUser, tenancyState])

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
        is_super_admin: isSuperAdmin(abmUser.user_id),
        workspace_org_id: workspace?.orgId || abmUser.org_id,
        impersonating: Boolean(workspace?.orgId && workspace.orgId !== abmUser.org_id),
      }
      identifyUser(abmUser, identifyExtras)
      identifyCrispUser(abmUser, identifyExtras)
    })()
    return () => {
      cancelled = true
    }
  }, [abmUser, tenancyState])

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
    if (!session || !abmUser?.user_verified || abmUser.access_enabled || needsOnboarding(abmUser)) {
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
  }, [session, abmUser?.user_id, abmUser?.user_verified, abmUser?.access_enabled, abmUser?.onboarding_complete])

  useEffect(() => {
    if (!session || !abmUser?.user_verified || abmUser.access_enabled) {
      accessPendingNavBootRef.current = false
      return
    }
    if (needsOnboarding(abmUser)) return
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
    abmUser?.onboarding_complete,
    activeNavId,
    pathname,
    navigate,
  ])

  useEffect(() => {
    if (abmUser?.access_enabled && activeNavId === GETTING_STARTED_NAV_ID) {
      navigate(PATH.qualify, { replace: true })
    }
  }, [abmUser?.access_enabled, activeNavId, navigate])

  const handleAuthenticated = (user) => {
    if (user) setAbmUser(user)
    setLoginEmailHint('')
    setAuthInProgress(false)
    setPasswordRecovery(false)
    setPasswordRecoveryEvent(false)
    clearPendingPasswordSetup()
    capture('user logged in')
  }

  const handleWorkspaceSelected = () => {
    setTenancyState('ready')
  }

  const handleOnboardingComplete = async () => {
    try {
      await markOnboardingComplete()
      clearOnboardingDraft(abmUser?.user_id)
      const user = await refreshCurrentAbmUser()
      setAbmUser(user)
      setQualifyInitialTab('segments')
      capture('onboarding complete')
      backfillQueuedPortfolioProcessing().catch((err) =>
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

  const handleOpenPeopleForAccount = (accountName, segments) => {
    setPeopleFilter({ accountName, segments })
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

  const handleOpenPeopleForSegmentOnly = (segment) => handleOpenPeopleForAccount(undefined, [segment])

  const handleOpenCohort = (projectId) => {
    setAccountsRefreshToken((t) => t + 1)
    setProspectRefreshToken((t) => t + 1)
    capture('cohort opened', { project_id: projectId })
    navigate(prospectPath(projectId))
  }

  const handleCohortUpdated = ({ name, latestUpdate, status }) => {
    if (status) {
      setSelectedCohort((prev) => (prev ? { ...prev, status } : prev))
      setSelectedCampaign((prev) => (prev ? { ...prev, status, latestUpdate: latestUpdate || prev.latestUpdate } : prev))
      setProspectRefreshToken((t) => t + 1)
    }
    if (name) {
      setSelectedCohort((prev) => (prev ? { ...prev, name } : prev))
      setCohortHeaderContext((prev) =>
        prev
          ? {
              ...prev,
              projectName: name,
              latestUpdate: latestUpdate || prev.latestUpdate,
            }
          : prev,
      )
      setSelectedCampaign((prev) =>
        prev ? { ...prev, name, latestUpdate: latestUpdate || prev.latestUpdate } : prev,
      )
      setProspectRefreshToken((t) => t + 1)
    }
  }

  const handleCampaignAccountChange = (accountId, campaign) => {
    if (!selectedCohortId || !accountId || !campaign) return
    setCampaignBuilderSnapshot(selectedCohortId, accountId, campaign)
    setCampaignsByAccountId((prev) => {
      const next = { ...prev, [String(accountId)]: campaign }
      setSelectedCampaign(
        summarizeCohortCampaigns(Object.values(next), {
          projectName: selectedCohort?.name,
          cohortContext: cohortHeaderContext,
        }),
      )
      return next
    })
  }

  const showCohortList = activeNavId === 'prospect' && !selectedCohortId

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
  const onboardingDue = needsOnboarding(abmUser)
  const accessPending = Boolean(
    session && abmUser?.user_verified && !abmUser.access_enabled && !onboardingDue,
  )
  // Profile stays interactive while access is pending (Log out lives there; banner also has Sign out).
  const accessShellLocked =
    accessPending && activeNavId !== 'profile' && activeNavId !== GETTING_STARTED_NAV_ID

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
    planGate,
    accessPending,
  })

  useEffect(() => {
    if (!requiredPath || requiredPath === pathname) return
    navigate(requiredPath, { replace: true })
  }, [requiredPath, pathname, navigate])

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
                        if (abmUser?.user_id) signupTeamProvisions.delete(abmUser.user_id)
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
        userId={abmUser?.user_id}
        firstName={abmUser?.first_name || abmUser?.full_name?.split(' ')[0] || 'there'}
        onComplete={handleOnboardingComplete}
        view={pathname === PATH.profile ? 'profile' : 'wizard'}
        onOpenProfile={() => navigate(PATH.profile)}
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

  if (planGate === 'loading') {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh' }}>
        <Spin />
      </div>
    )
  }

  if (planGate === 'expired') {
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
        superAdmin={isSuperAdmin(abmUser?.user_id)}
        showGettingStarted={accessPending}
      />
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
        <TrialPlanBanner />
        {selectedCohortId && isAnyCampaignJobBusy(Object.values(campaignsByAccountId)) ? (
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              marginBottom: 12,
              color: brandNavy,
              fontWeight: 600,
              fontSize: 14,
              lineHeight: 1.4,
            }}
          >
            <LoadingOutlined spin style={{ fontSize: 15, color: brandNavy }} />
            <span>Campaign creation in progress — messaging or sequences are being generated.</span>
          </div>
        ) : null}
        {selectedCohortId && hasAnyFailedCampaign(Object.values(campaignsByAccountId)) ? (
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              marginBottom: 12,
              color: '#cf1322',
              fontWeight: 600,
              fontSize: 14,
              lineHeight: 1.4,
            }}
          >
            <ExclamationCircleOutlined style={{ fontSize: 15 }} />
            <span>
              {mergeCampaignMetadata(selectedCampaign?.metadata, {}).builder.error ||
                'Campaign needs attention — open Create on that account row to retry.'}
            </span>
          </div>
        ) : null}
        {/* Ask Automatisor page disabled until feature-ready:
            activeNavId === 'ask' ? <AskAutomatisorPage /> : ... */}
        <NavKeepAlive active={activeNavId === GETTING_STARTED_NAV_ID} preventScroll>
          <GettingStartedPage />
        </NavKeepAlive>
        <NavKeepAlive active={activeNavId === 'qualify'}>
          <DiscoverPage
            initialActiveTab={qualifyInitialTab}
            onOpenAccountsForSegment={handleOpenAccountsForSegment}
            onOpenFacilitiesForSegment={handleOpenFacilitiesForSegmentOnly}
            onOpenPeopleForSegment={handleOpenPeopleForSegmentOnly}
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
          <SignupRequestsPage />
        </NavKeepAlive>
        <NavKeepAlive active={activeNavId === 'settings'}>
          <SettingsPage />
        </NavKeepAlive>
        <NavKeepAlive active={showCohortList}>
          <ProspectPage
            onOpenCohort={handleOpenCohort}
            isActive={showCohortList}
            refreshToken={prospectRefreshToken}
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
        <NavKeepAlive active={activeNavId === 'prospect' && Boolean(selectedCohortId)}>
          {cohortLoading ? (
            <div style={{ display: 'flex', justifyContent: 'center', padding: 48 }}>
              <Spin />
            </div>
          ) : (
            <>
              {selectedCohort && (
                <Breadcrumb
                  items={[
                    { title: <a onClick={() => navigate(PATH.prospect)}>Prospect</a> },
                    { title: selectedCohort.name },
                  ]}
                />
              )}
              <CampaignCard
                campaign={selectedCampaign}
                projectId={selectedCohortId}
                cohortStatus={selectedCohort?.status}
                syncedToIcp={Boolean(selectedCohort?.icpId)}
                onAccountAdded={() => setAccountsRefreshToken((t) => t + 1)}
                onCohortUpdated={handleCohortUpdated}
                onCohortArchived={() => {
                  setSelectedCohort(null)
                  setSelectedCampaign(null)
                  setCampaignsByAccountId({})
                  setProspectRefreshToken((t) => t + 1)
                  navigate(PATH.prospect)
                }}
              />
              <AccountsTable
                refreshToken={accountsRefreshToken}
                projectId={selectedCohortId}
                cohortStatus={selectedCohort?.status}
                campaignsByAccountId={campaignsByAccountId}
                onCampaignChange={handleCampaignAccountChange}
                onOpenFacilityResearch={handleOpenFacilityResearch}
                isActive={activeNavId === 'prospect' && Boolean(selectedCohortId)}
              />
            </>
          )}
        </NavKeepAlive>
        </div>
      </div>
    </div>
  )
}

export default App

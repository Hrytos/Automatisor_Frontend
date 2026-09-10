import { useEffect, useState } from 'react'
import { Breadcrumb, Spin } from 'antd'
import AccountsTable from './AccountsTable.jsx'
import CampaignCard from './CampaignCard.jsx'
import NavigationPanel from './NavigationPanel.jsx'
import ProspectPage from './ProspectPage.jsx'
import FacilitiesPage from './FacilitiesPage.jsx'
import FacilityResearchPage from './FacilityResearchPage.jsx'
// import AskAutomatisorPage from './AskAutomatisorPage.jsx'
import DiscoverPage from './DiscoverPage.jsx'
import AccountsPage from './AccountsPage.jsx'
import PeoplePage from './PeoplePage.jsx'
import ProfilePage from './ProfilePage.jsx'
import SettingsPage from './SettingsPage.jsx'
import AuthPage from './AuthPage.jsx'
import OrgSelectPage from './OrgSelectPage.jsx'
import SignupPendingPage from './SignupPendingPage.jsx'
import SignupRequestsPage from './SignupRequestsPage.jsx'
import { getSession, onAuthStateChange } from './api/auth.js'
import { getProject } from './api/projects.js'
import { ensureCampaignForProject } from './api/campaigns.js'
import { POST_LOGIN_NAV_ID } from './authConfig.js'
import { refreshCurrentAbmUser } from './lib/abmUser.js'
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
import { capture, captureScreenView, identifyUser } from './lib/analytics.js'

function resolveAnalyticsScreen({
  session,
  abmUser,
  authInProgress,
  tenancyState,
  activeNavId,
  selectedCohortId,
  selectedFacility,
}) {
  const needsLogin = authInProgress || !session || (abmUser && !abmUser.user_verified)
  if (needsLogin) return 'auth'
  if (abmUser && !abmUser.access_enabled) return 'signup_pending'
  if (tenancyState === 'loading') return null
  if (tenancyState === 'org-select') return 'org_select'
  if (activeNavId === 'facilities') return selectedFacility ? 'facility_research' : 'facilities'
  if (activeNavId === 'prospect') return selectedCohortId ? 'prospect_cohort' : 'prospect'
  return activeNavId || null
}

function App() {
  const [accountsRefreshToken, setAccountsRefreshToken] = useState(0)
  const [activeNavId, setActiveNavId] = useState('prospect')
  const [selectedCohortId, setSelectedCohortId] = useState(null)
  const [selectedCohort, setSelectedCohort] = useState(null)
  const [selectedCampaign, setSelectedCampaign] = useState(null)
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

  useEffect(() => {
    let cancelled = false
    getSession()
      .then((s) => {
        if (!cancelled) setSession(s)
      })
      .catch(() => {
        if (!cancelled) setSession(null)
      })
    const enterPasswordSetupMode = (nextSession) => {
      consumePendingPasswordSetup()
      markPendingPasswordSetup(nextSession?.user?.email)
      setPasswordRecovery(true)
    }

    const subscription = onAuthStateChange((s, event) => {
      if (event === 'PASSWORD_RECOVERY') {
        enterPasswordSetupMode(s)
      } else if (
        s &&
        (event === 'SIGNED_IN' || event === 'INITIAL_SESSION') &&
        consumePendingPasswordSetup()
      ) {
        enterPasswordSetupMode(s)
      }
      if (!s) {
        clearPendingPasswordSetup()
        setPasswordRecovery(false)
      }
      setSession(s)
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
      return
    }
    let cancelled = false
    setCohortLoading(true)
    Promise.all([getProject(selectedCohortId), ensureCampaignForProject(selectedCohortId)])
      .then(([project, campaign]) => {
        if (cancelled) return
        setSelectedCohort(project)
        setSelectedCampaign(campaign)
      })
      .catch((err) => {
        console.error('Failed to load cohort', err)
        if (!cancelled) {
          setSelectedCohort(null)
          setSelectedCampaign(null)
        }
      })
      .finally(() => {
        if (!cancelled) setCohortLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [selectedCohortId])

  useEffect(() => {
    if (!session) {
      setAbmUser(null)
      setAbmUserLoading(false)
      setTenancyState('loading')
      return undefined
    }

    let cancelled = false
    setAbmUserLoading(true)
    refreshCurrentAbmUser()
      .then((user) => {
        if (!cancelled) setAbmUser(user)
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
    if (!session || !abmUser?.user_verified || !abmUser.access_enabled) {
      if (!session) setTenancyState('loading')
      return undefined
    }

    let cancelled = false
    ;(async () => {
      try {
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
    if (!abmUser?.user_id || !abmUser.user_verified || !abmUser.access_enabled) return undefined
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
      identifyUser(abmUser, {
        team_id: teamId,
        is_super_admin: isSuperAdmin(abmUser.user_id),
        workspace_org_id: workspace?.orgId || abmUser.org_id,
        impersonating: Boolean(workspace?.orgId && workspace.orgId !== abmUser.org_id),
      })
    })()
    return () => {
      cancelled = true
    }
  }, [abmUser, tenancyState])

  useEffect(() => {
    const screen = resolveAnalyticsScreen({
      session,
      abmUser,
      authInProgress,
      tenancyState,
      activeNavId,
      selectedCohortId,
      selectedFacility,
    })
    if (screen) captureScreenView(screen)
  }, [session, abmUser, authInProgress, tenancyState, activeNavId, selectedCohortId, selectedFacility])

  const handleAuthenticated = (user) => {
    if (user) setAbmUser(user)
    setLoginEmailHint('')
    setAuthInProgress(false)
    setPasswordRecovery(false)
    clearPendingPasswordSetup()
    setActiveNavId(POST_LOGIN_NAV_ID)
    capture('user logged in')
  }

  const handleWorkspaceSelected = () => {
    setActiveNavId(POST_LOGIN_NAV_ID)
    setTenancyState('ready')
  }

  const handleSwitchOrg = () => {
    capture('workspace switched')
    clearSelectedWorkspace()
    clearTeamIdCache()
    setTenancyState('org-select')
  }

  const handleNavChange = (id) => {
    setActiveNavId(id)
    if (id === 'prospect') setSelectedCohortId(null)
    if (id === 'facilities') {
      setSelectedFacility(null)
      setFacilitiesFilter(null)
    }
    if (id === 'people') setPeopleFilter(null)
    if (id === 'accounts') setAccountsFilter(null)
  }

  const handleOpenFacilitiesForSegment = (accountName, segment) => {
    setSelectedFacility(null)
    setFacilitiesFilter({ accountName, segment })
    setActiveNavId('facilities')
  }

  const handleOpenPeopleForAccount = (accountName, segments) => {
    setPeopleFilter({ accountName, segments })
    setActiveNavId('people')
  }

  const handleOpenAccountsForSegment = (segment) => {
    setAccountsFilter({ segment })
    setActiveNavId('accounts')
  }

  const handleOpenFacilitiesForSegmentOnly = (segment) => handleOpenFacilitiesForSegment(undefined, segment)

  const handleOpenFacilityResearch = (facility) => {
    setSelectedFacility(facility)
    setFacilitiesFilter(null)
    setActiveNavId('facilities')
  }

  const handleOpenPeopleForSegmentOnly = (segment) => handleOpenPeopleForAccount(undefined, [segment])

  const handleOpenCohort = (projectId) => {
    setActiveNavId('prospect')
    setSelectedCohortId(projectId)
    capture('cohort opened', { project_id: projectId })
  }

  const showCohortList = activeNavId === 'prospect' && !selectedCohortId

  const sessionEmail = session?.user?.email || ''
  const incompleteFirstTimeSetup = needsFirstTimePasswordSetup(abmUser)
  const showPasswordSetup = shouldShowPasswordSetup({
    session,
    abmUser,
    passwordRecovery,
  })
  const needsLoginFlow =
    authInProgress ||
    !session ||
    (abmUser && !abmUser.user_verified && !incompleteFirstTimeSetup)
  const accessPending = Boolean(session && abmUser?.user_verified && !abmUser.access_enabled)

  if (session === undefined) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh' }}>
        <Spin />
      </div>
    )
  }

  if (showPasswordSetup) {
    return (
      <AuthPage
        passwordRecovery
        initialEmail={sessionEmail || loginEmailHint || abmUser?.email || ''}
        onAuthInProgressChange={setAuthInProgress}
        onAuthenticated={handleAuthenticated}
      />
    )
  }

  if (needsLoginFlow) {
    return (
      <AuthPage
        initialEmail={loginEmailHint || abmUser?.email || ''}
        onAuthInProgressChange={setAuthInProgress}
        onAuthenticated={handleAuthenticated}
      />
    )
  }

  if (session && abmUserLoading && !abmUser) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh' }}>
        <Spin />
      </div>
    )
  }

  if (session && !abmUser) {
    return (
      <AuthPage
        initialEmail={loginEmailHint || ''}
        onAuthInProgressChange={setAuthInProgress}
        onAuthenticated={handleAuthenticated}
      />
    )
  }

  if (accessPending) {
    return <SignupPendingPage email={abmUser.email} />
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

  return (
    <div className="app-layout">
      <NavigationPanel
        activeNavId={activeNavId}
        onNavChange={handleNavChange}
        superAdmin={isSuperAdmin(abmUser?.user_id)}
      />
      <div className="app-shell">
        {/* Ask Automatisor page disabled until feature-ready:
            activeNavId === 'ask' ? <AskAutomatisorPage /> : ... */}
        {activeNavId === 'discover' ? (
          <DiscoverPage
            onOpenAccountsForSegment={handleOpenAccountsForSegment}
            onOpenFacilitiesForSegment={handleOpenFacilitiesForSegmentOnly}
            onOpenPeopleForSegment={handleOpenPeopleForSegmentOnly}
            onOpenCohort={handleOpenCohort}
          />
        ) : activeNavId === 'accounts' ? (
          <AccountsPage
            onOpenFacilities={handleOpenFacilitiesForSegment}
            onOpenPeople={handleOpenPeopleForAccount}
            onOpenFacilityResearch={handleOpenFacilityResearch}
            filter={accountsFilter}
            onClearFilter={() => setAccountsFilter(null)}
          />
        ) : activeNavId === 'people' ? (
          <PeoplePage filter={peopleFilter} onClearFilter={() => setPeopleFilter(null)} />
        ) : activeNavId === 'profile' ? (
          <ProfilePage onSwitchOrg={handleSwitchOrg} onOpenRequests={() => setActiveNavId('requests')} />
        ) : activeNavId === 'requests' ? (
          <SignupRequestsPage />
        ) : activeNavId === 'settings' ? (
          <SettingsPage />
        ) : showCohortList ? (
          <ProspectPage onOpenCohort={handleOpenCohort} />
        ) : activeNavId === 'facilities' ? (
          selectedFacility ? (
            <FacilityResearchPage
              accountId={selectedFacility.accountId}
              accountName={selectedFacility.account.name}
              address={selectedFacility.address}
              siteId={selectedFacility.siteId || selectedFacility.facilityKey || ''}
              onBackToFacilities={(accountName) => {
                setSelectedFacility(null)
                if (accountName) setFacilitiesFilter({ accountName })
              }}
            />
          ) : (
            <FacilitiesPage
              onOpenFacility={setSelectedFacility}
              filter={facilitiesFilter}
              onClearFilter={() => setFacilitiesFilter(null)}
            />
          )
        ) : cohortLoading ? (
          <div style={{ display: 'flex', justifyContent: 'center', padding: 48 }}>
            <Spin />
          </div>
        ) : (
          <>
            {selectedCohort && (
              <Breadcrumb
                items={[
                  { title: <a onClick={() => handleNavChange('prospect')}>Prospect</a> },
                  { title: selectedCohort.name },
                ]}
              />
            )}
            <CampaignCard
              campaign={selectedCampaign}
              syncedToIcp={Boolean(selectedCohort?.icpId)}
              onAccountAdded={() => setAccountsRefreshToken((t) => t + 1)}
            />
            <AccountsTable
              refreshToken={accountsRefreshToken}
              projectId={selectedCohortId}
              onOpenFacilityResearch={handleOpenFacilityResearch}
            />
          </>
        )}
      </div>
    </div>
  )
}

export default App

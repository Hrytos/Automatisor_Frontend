import { useEffect, useState } from 'react'
import { Breadcrumb, Spin } from 'antd'
import AccountsTable from './AccountsTable.jsx'
import CampaignCard from './CampaignCard.jsx'
import NavigationPanel from './NavigationPanel.jsx'
import ProspectPage from './ProspectPage.jsx'
import FacilitiesPage from './FacilitiesPage.jsx'
import FacilityResearchPage from './FacilityResearchPage.jsx'
import AskAutomatisorPage from './AskAutomatisorPage.jsx'
import DiscoverPage from './DiscoverPage.jsx'
import AccountsPage from './AccountsPage.jsx'
import PeoplePage from './PeoplePage.jsx'
import ProfilePage from './ProfilePage.jsx'
import AuthPage from './AuthPage.jsx'
import { clearAllAbmPocChats } from './api/abmChat.js'
import { getSession, onAuthStateChange } from './api/auth.js'
import { getProject } from './api/projects.js'
import { getCampaignForProject } from './api/campaigns.js'
import { POST_LOGIN_NAV_ID } from './authConfig.js'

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
  const [chatsReady, setChatsReady] = useState(false)
  const [session, setSession] = useState(undefined)

  useEffect(() => {
    let cancelled = false
    getSession()
      .then((s) => {
        if (!cancelled) setSession(s)
      })
      .catch(() => {
        if (!cancelled) setSession(null)
      })
    const subscription = onAuthStateChange((s) => setSession(s))
    return () => {
      cancelled = true
      subscription.unsubscribe()
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    clearAllAbmPocChats()
      .catch((err) => console.error('Failed to clear ABM-poc chats', err))
      .finally(() => {
        if (!cancelled) setChatsReady(true)
      })
    return () => {
      cancelled = true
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
    Promise.all([getProject(selectedCohortId), getCampaignForProject(selectedCohortId)])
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

  const handleAuthenticated = () => setActiveNavId(POST_LOGIN_NAV_ID)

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

  const handleOpenPeopleForSegmentOnly = (segment) => handleOpenPeopleForAccount(undefined, [segment])

  const showCohortList = activeNavId === 'prospect' && !selectedCohortId

  if (session === undefined) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh' }}>
        <Spin />
      </div>
    )
  }

  if (!session) {
    return <AuthPage onAuthenticated={handleAuthenticated} />
  }

  return (
    <div className="app-layout">
      <NavigationPanel activeNavId={activeNavId} onNavChange={handleNavChange} />
      <div className="app-shell">
        {!chatsReady ? (
          <div style={{ display: 'flex', justifyContent: 'center', padding: 48 }}>
            <Spin />
          </div>
        ) : activeNavId === 'ask' ? (
          <AskAutomatisorPage />
        ) : activeNavId === 'discover' ? (
          <DiscoverPage
            onOpenAccountsForSegment={handleOpenAccountsForSegment}
            onOpenFacilitiesForSegment={handleOpenFacilitiesForSegmentOnly}
            onOpenPeopleForSegment={handleOpenPeopleForSegmentOnly}
          />
        ) : activeNavId === 'accounts' ? (
          <AccountsPage
            onOpenFacilities={handleOpenFacilitiesForSegment}
            onOpenPeople={handleOpenPeopleForAccount}
            filter={accountsFilter}
            onClearFilter={() => setAccountsFilter(null)}
          />
        ) : activeNavId === 'people' ? (
          <PeoplePage filter={peopleFilter} onClearFilter={() => setPeopleFilter(null)} />
        ) : activeNavId === 'profile' ? (
          <ProfilePage />
        ) : showCohortList ? (
          <ProspectPage onOpenCohort={setSelectedCohortId} />
        ) : activeNavId === 'facilities' ? (
          selectedFacility ? (
            <FacilityResearchPage
              accountId={selectedFacility.accountId}
              accountName={selectedFacility.account.name}
              address={selectedFacility.address}
              onBackToFacilities={() => setSelectedFacility(null)}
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
              onAccountAdded={() => setAccountsRefreshToken((t) => t + 1)}
            />
            <AccountsTable refreshToken={accountsRefreshToken} projectId={selectedCohortId} />
          </>
        )}
      </div>
    </div>
  )
}

export default App

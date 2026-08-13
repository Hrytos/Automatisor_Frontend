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
import SettingsPage from './SettingsPage.jsx'
import AuthPage from './AuthPage.jsx'
import { cohorts } from './cohorts.js'
import { clearAllAbmPocChats } from './api/abmChat.js'
import { getSession, onAuthStateChange } from './api/auth.js'
import { POST_LOGIN_NAV_ID } from './authConfig.js'

function App() {
  const [accountsRefreshToken, setAccountsRefreshToken] = useState(0)
  const [activeNavId, setActiveNavId] = useState('prospect')
  const [selectedCohortId, setSelectedCohortId] = useState(null)
  const [selectedFacility, setSelectedFacility] = useState(null)
  const [facilitiesFilter, setFacilitiesFilter] = useState(null)
  const [peopleFilter, setPeopleFilter] = useState(null)
  const [accountsFilter, setAccountsFilter] = useState(null)
  const [chatsReady, setChatsReady] = useState(false)
  const [session, setSession] = useState(undefined)

  // undefined = checking for an existing session, null = logged out.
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

  // Wipe Ask chats once on app load so Facilities and Prospect share the same refresh reset.
  // Gate the shell until wipe finishes so Ask cannot reload stale history mid-delete.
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
  const selectedCohort = cohorts.find((c) => c.id === selectedCohortId)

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
        ) : activeNavId === 'settings' ? (
          <SettingsPage />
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
            <CampaignCard onAccountAdded={() => setAccountsRefreshToken((t) => t + 1)} />
            <AccountsTable refreshToken={accountsRefreshToken} />
          </>
        )}
      </div>
    </div>
  )
}

export default App

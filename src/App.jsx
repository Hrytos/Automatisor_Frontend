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
import { cohorts } from './cohorts.js'
import { clearAllAbmPocChats } from './api/abmChat.js'

function App() {
  const [accountsRefreshToken, setAccountsRefreshToken] = useState(0)
  const [activeNavId, setActiveNavId] = useState('prospect')
  const [selectedCohortId, setSelectedCohortId] = useState(null)
  const [selectedFacility, setSelectedFacility] = useState(null)
  const [chatsReady, setChatsReady] = useState(false)

  // Wipe signal/fitment Ask chats on refresh; facility report chats persist in automatisor_chatbot.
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

  const handleNavChange = (id) => {
    setActiveNavId(id)
    if (id === 'prospect') setSelectedCohortId(null)
    if (id === 'facilities') setSelectedFacility(null)
  }

  const showCohortList = activeNavId === 'prospect' && !selectedCohortId
  const selectedCohort = cohorts.find((c) => c.id === selectedCohortId)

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
          <DiscoverPage />
        ) : activeNavId === 'accounts' ? (
          <AccountsPage />
        ) : activeNavId === 'people' ? (
          <PeoplePage />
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
            <FacilitiesPage onOpenFacility={setSelectedFacility} />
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

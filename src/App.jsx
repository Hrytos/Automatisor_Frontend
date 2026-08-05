import { useState } from 'react'
import { Breadcrumb } from 'antd'
import AccountsTable from './AccountsTable.jsx'
import CampaignCard from './CampaignCard.jsx'
import NavigationPanel from './NavigationPanel.jsx'
import ProspectPage from './ProspectPage.jsx'
import FacilitiesPage from './FacilitiesPage.jsx'
import FacilityResearchPage from './FacilityResearchPage.jsx'
import AskAutomatisorPage from './AskAutomatisorPage.jsx'
import DiscoverPage from './DiscoverPage.jsx'
import AccountsPage from './AccountsPage.jsx'
import { cohorts } from './cohorts.js'

function App() {
  const [accountsRefreshToken, setAccountsRefreshToken] = useState(0)
  const [activeNavId, setActiveNavId] = useState('prospect')
  const [selectedCohortId, setSelectedCohortId] = useState(null)
  const [selectedFacility, setSelectedFacility] = useState(null)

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
        {activeNavId === 'ask' ? (
          <AskAutomatisorPage />
        ) : activeNavId === 'discover' ? (
          <DiscoverPage />
        ) : activeNavId === 'accounts' ? (
          <AccountsPage />
        ) : showCohortList ? (
          <ProspectPage onOpenCohort={setSelectedCohortId} />
        ) : activeNavId === 'facilities' ? (
          selectedFacility ? (
            <FacilityResearchPage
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

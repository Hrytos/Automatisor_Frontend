import { useState } from 'react'
import { Breadcrumb } from 'antd'
import AccountsTable from './AccountsTable.jsx'
import CampaignCard from './CampaignCard.jsx'
import NavigationPanel from './NavigationPanel.jsx'
import ProspectPage from './ProspectPage.jsx'
import FacilitiesPage from './FacilitiesPage.jsx'
import { cohorts } from './cohorts.js'

function App() {
  const [accountsRefreshToken, setAccountsRefreshToken] = useState(0)
  const [activeNavId, setActiveNavId] = useState('prospect')
  const [selectedCohortId, setSelectedCohortId] = useState(null)

  const handleNavChange = (id) => {
    setActiveNavId(id)
    if (id === 'prospect') setSelectedCohortId(null)
  }

  const showCohortList = activeNavId === 'prospect' && !selectedCohortId
  const selectedCohort = cohorts.find((c) => c.id === selectedCohortId)

  return (
    <div className="app-layout">
      <NavigationPanel activeNavId={activeNavId} onNavChange={handleNavChange} />
      <div className="app-shell">
        {showCohortList ? (
          <ProspectPage onOpenCohort={setSelectedCohortId} />
        ) : activeNavId === 'facilities' ? (
          <FacilitiesPage />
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

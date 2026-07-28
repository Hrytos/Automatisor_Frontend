import { useState } from 'react'
import AccountsTable from './AccountsTable.jsx'
import CampaignCard from './CampaignCard.jsx'
import NavigationPanel from './NavigationPanel.jsx'

function App() {
  const [accountsRefreshToken, setAccountsRefreshToken] = useState(0)

  return (
    <div className="app-layout">
      <NavigationPanel />
      <div className="app-shell">
        <CampaignCard onAccountAdded={() => setAccountsRefreshToken((t) => t + 1)} />
        <AccountsTable refreshToken={accountsRefreshToken} />
      </div>
    </div>
  )
}

export default App

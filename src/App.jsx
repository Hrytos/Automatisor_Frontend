import { useState } from 'react'
import AccountsTable from './AccountsTable.jsx'
import CampaignCard from './CampaignCard.jsx'

function App() {
  const [accountsRefreshToken, setAccountsRefreshToken] = useState(0)

  return (
    <div style={{ padding: 24 }}>
      <CampaignCard onAccountAdded={() => setAccountsRefreshToken((t) => t + 1)} />
      <AccountsTable refreshToken={accountsRefreshToken} />
    </div>
  )
}

export default App

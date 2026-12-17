import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { message } from 'antd'
import SyncedCohortModal from '../SyncedCohortModal.jsx'
import { createCampaignFromSites } from '../api/projects.js'
import { capture } from '../lib/analytics.js'
import { prospectPath } from '../appRoutes.js'

/**
 * "Create campaign" from the Accounts and Facilities action columns.
 * Same panel as Qualify, with a fixed list of sites instead of the fitment picker.
 * `sites`: [{ accountId, siteId?, accountName, accountLogo, address }]
 * `accountOnly`: the sites are shown for reference, but only their accounts go into the campaign.
 */
export default function CreateCampaignDrawer({ open, onClose, sites, source, accountOnly = false }) {
  const navigate = useNavigate()
  const [creating, setCreating] = useState(false)

  const handleCreate = async ({ name, sites: chosen }) => {
    setCreating(true)
    try {
      const toAdd = accountOnly ? chosen.map((s) => ({ accountId: s.accountId })) : chosen
      const row = await createCampaignFromSites({ name, sites: toAdd })
      capture('cohort created', { source, account_count: new Set(chosen.map((s) => s.accountId)).size })
      message.success(`Created campaign "${row.name || name}"`)
      onClose()
      if (row?.id) navigate(prospectPath(row.id))
    } catch (err) {
      console.error('Failed to create campaign', err)
      message.error(err.message || 'Failed to create campaign')
    } finally {
      setCreating(false)
    }
  }

  return (
    <SyncedCohortModal
      open={open}
      title="Create campaign"
      fixedSites={sites || []}
      note={accountOnly ? 'Only the account is added to this campaign. The facilities below are shown for reference.' : ''}
      creating={creating}
      onCancel={onClose}
      onCreate={handleCreate}
    />
  )
}

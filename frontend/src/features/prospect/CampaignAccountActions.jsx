import { Space, Modal, message, Button, Tooltip } from 'antd'
import { FileTextOutlined, EditOutlined, InboxOutlined } from '@ant-design/icons'
import { brandOrange } from '../../tagStyles.js'
import {
  CAMPAIGN_STATUS,
  canAccessCampaignBuilder,
  inferCampaignTableAction,
  isCohortArchived,
} from '../../lib/campaignBuilderState.js'
import { archiveCampaignForProjectAccount } from '../../api/campaigns.js'

const ICON_ACTION_STYLE = { cursor: 'pointer', fontSize: 16 }

export function getCampaignAccountActionsState({
  account,
  projectId,
  cohortStatus,
  campaign,
  stage,
  tableRef,
  onCampaignChange,
}) {
  const cohortArchived = isCohortArchived(cohortStatus)
  const campaignArchived = cohortArchived || String(campaign?.status || '') === CAMPAIGN_STATUS.ARCHIVED
  const canArchive = Boolean(projectId && account && !cohortArchived && !campaignArchived)

  const tableAction =
    account && !cohortArchived ? inferCampaignTableAction(campaign || {}, account.id) : null

  const showCampaignButton =
    account && tableAction && tableAction !== 'archived' && tableAction !== 'none'

  const tryOpenCampaignBuilder = () => {
    if (!account || cohortArchived) return
    const row = tableRef.current?.getAccountRow?.(account.id) || account
    if ((row?.cohortFacilitiesCount ?? 0) <= 0) {
      message.warning('Please select a site to continue.')
      tableRef.current?.openPanel('Facilities', row)
      return
    }
    if (!canAccessCampaignBuilder({ stage, campaign })) {
      message.warning(
        'Finish people discovery for this account before opening the campaign builder.',
      )
      return
    }
    tableRef.current?.openCampaignBuilder(row)
  }

  const handleArchive = () => {
    if (!canArchive || !account) return
    Modal.confirm({
      title: 'Archive this campaign?',
      content: `Archive the campaign for ${account.name || 'this account'}?`,
      okText: 'Archive',
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          const updated = await archiveCampaignForProjectAccount(projectId, account.id)
          onCampaignChange?.(account.id, updated)
          message.success('Campaign archived')
        } catch (err) {
          message.error(err.message || 'Failed to archive campaign')
          throw err
        }
      },
    })
  }

  return {
    cohortArchived,
    campaignArchived,
    canArchive,
    tableAction,
    showCampaignButton,
    tryOpenCampaignBuilder,
    handleArchive,
  }
}

function campaignButtonLabel(action) {
  if (action === 'creating') return 'Creating'
  if (action === 'launch') return 'Launch'
  if (action === 'in_progress') return 'In progress'
  return 'Create Campaign'
}

const CAMPAIGN_BUTTON_STYLE = {
  backgroundColor: brandOrange,
  borderColor: brandOrange,
}

/** Primary CTA — top-right beside cohort title. */
export function CampaignCreateButton(props) {
  const { account, cohortStatus } = props
  const { cohortArchived, tableAction, showCampaignButton, tryOpenCampaignBuilder } =
    getCampaignAccountActionsState(props)

  if (cohortArchived || (account && !showCampaignButton)) return null

  return (
    <Button
      type="primary"
      size="middle"
      loading={tableAction === 'creating'}
      onClick={() => {
        if (!account) {
          message.info('Select an account in the table below.')
          return
        }
        if (tableAction === 'creating') return
        tryOpenCampaignBuilder()
      }}
      style={CAMPAIGN_BUTTON_STYLE}
    >
      {account ? campaignButtonLabel(tableAction) : 'Create Campaign'}
    </Button>
  )
}

/** Notes / Edit / Archive — horizontal icon row beside primary button. */
export function CampaignSecondaryToolbar(props) {
  const { account, tableRef, cohortStatus } = props
  const {
    cohortArchived,
    campaignArchived,
    canArchive,
    tryOpenCampaignBuilder,
    handleArchive,
  } = getCampaignAccountActionsState(props)

  if (isCohortArchived(cohortStatus)) return null

  const disabledOpacity = !account ? 0.35 : 1

  return (
    <Space size={14} className="prospect-campaign-secondary-toolbar">
      <Tooltip title="Notes">
        <FileTextOutlined
          style={{ ...ICON_ACTION_STYLE, opacity: disabledOpacity }}
          onClick={() => account && tableRef.current?.openPanel('Notes', account)}
        />
      </Tooltip>
      <Tooltip title="Edit">
        <EditOutlined
          style={{
            ...ICON_ACTION_STYLE,
            opacity: cohortArchived || !account ? 0.35 : 1,
            cursor: cohortArchived || !account ? 'not-allowed' : 'pointer',
          }}
          onClick={() => account && !cohortArchived && tryOpenCampaignBuilder()}
        />
      </Tooltip>
      <Tooltip title={campaignArchived ? 'Archived' : 'Archive'}>
        <InboxOutlined
          style={{
            ...ICON_ACTION_STYLE,
            opacity: !account || (!canArchive && !campaignArchived) ? 0.35 : 1,
            cursor: !account || (!canArchive && !campaignArchived) ? 'not-allowed' : 'pointer',
            color: campaignArchived ? brandOrange : undefined,
          }}
          onClick={() => account && canArchive && handleArchive()}
        />
      </Tooltip>
    </Space>
  )
}

/** @deprecated split into CampaignCreateButton + CampaignSecondaryToolbar */
export default function CampaignAccountActionsPanel(props) {
  return (
    <>
      <CampaignSecondaryToolbar {...props} />
      <CampaignCreateButton {...props} />
    </>
  )
}

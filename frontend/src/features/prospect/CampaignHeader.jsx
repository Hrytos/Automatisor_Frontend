import { useEffect, useState } from 'react'
import { Card, Tag, Button, Space, Typography, Tooltip } from 'antd'
import { primaryTagStyle, syncedIcpTagStyle } from '../../tagStyles.js'
import { CAMPAIGN_STATUS, isCohortArchived } from '../../lib/campaignBuilderState.js'
import AddAccountModal from '../../AddAccountModal.jsx'
import CampaignTypeTag from '../../components/CampaignTypeTag.jsx'
import { getTeamPlanContext } from '../../plans/index.js'
import {
  CAMPAIGN_MULTI_ACCOUNT_PLAN_MESSAGE,
  getCampaignAccountsPerProjectLimit,
} from './planCampaign.js'
import { listAccountsForProject } from '../../api/accounts.js'
import { projectHasReplies } from '../../api/conversations.js'
import ReplyReceivedTag from '../../components/ReplyReceivedTag.jsx'

const { Text } = Typography

function formatCampaignDate(value) {
  if (!value) return '—'
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return String(value)
  return parsed.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

function formatLatestUpdate(value) {
  const raw = String(value || '').trim()
  if (!raw) return '—'
  const parsed = new Date(raw)
  const looksLikeTimestamp = !Number.isNaN(parsed.getTime()) && /^\d{4}-\d{2}-\d{2}(T|\s|$)/.test(raw)
  if (looksLikeTimestamp) {
    return parsed.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
  }
  return raw
}

function Field({ label, children, className }) {
  return (
    <div className={className}>
      <Text type="secondary" className="prospect-campaign-header__field-label">
        {label}
      </Text>
      <div className="prospect-campaign-header__field-value">{children}</div>
    </div>
  )
}

function CampaignHeader({
  campaign,
  projectId,
  cohortStatus,
  syncedToIcp = false,
  personalisationLevel = null,
  onAccountAdded,
  accountsRefreshToken = 0,
  primaryAction = null,
  secondaryActions = null,
}) {
  const [addAccountOpen, setAddAccountOpen] = useState(false)
  const [linkedAccountCount, setLinkedAccountCount] = useState(0)
  const [accountCapMessage, setAccountCapMessage] = useState(null)

  const data = campaign || {
    name: 'Campaign',
    tags: [],
    status: 'Active',
    startedOn: null,
    latestUpdate: '',
  }

  const displayStatus = isCohortArchived(cohortStatus)
    ? CAMPAIGN_STATUS.ARCHIVED
    : data.status || cohortStatus || 'Active'
  const cohortArchived = isCohortArchived(displayStatus)
  const isIcpSynced = Boolean(syncedToIcp || data.icpId)
  const displayPersonalisation =
    personalisationLevel || data.personalisationLevel || 'Account'

  const [hasReply, setHasReply] = useState(false)
  useEffect(() => {
    const id = projectId ?? data?.projectId
    if (!id) return undefined
    let cancelled = false
    projectHasReplies(id)
      .then((value) => {
        if (!cancelled) setHasReply(value)
      })
      .catch(() => {
        if (!cancelled) setHasReply(false)
      })
    return () => {
      cancelled = true
    }
  }, [projectId, data?.projectId])

  useEffect(() => {
    if (!projectId) return undefined
    let cancelled = false
    Promise.all([listAccountsForProject(projectId), getTeamPlanContext()])
      .then(([rows, plan]) => {
        if (cancelled) return
        const count = (rows || []).length
        setLinkedAccountCount(count)
        const limit = getCampaignAccountsPerProjectLimit(plan)
        if (limit != null && count >= limit) {
          setAccountCapMessage(CAMPAIGN_MULTI_ACCOUNT_PLAN_MESSAGE)
        } else {
          setAccountCapMessage(null)
        }
      })
      .catch(() => {
        if (!cancelled) setAccountCapMessage(null)
      })
    return () => {
      cancelled = true
    }
  }, [projectId, addAccountOpen, accountsRefreshToken])

  const addAccountEligible = !isIcpSynced && !cohortArchived
  const addAccountBlockedByPlan = Boolean(accountCapMessage)
  const canOpenAddAccountModal = addAccountEligible && !addAccountBlockedByPlan
  const showAddAccountControl = addAccountEligible && Boolean(primaryAction || secondaryActions)

  const addAccountButton = showAddAccountControl ? (
    <Tooltip title={addAccountBlockedByPlan ? accountCapMessage : undefined}>
      <span className="prospect-campaign-header__add-account-wrap">
        <Button
          type="default"
          disabled={addAccountBlockedByPlan}
          onClick={() => {
            if (addAccountBlockedByPlan) return
            setAddAccountOpen(true)
          }}
        >
          + Add Account
        </Button>
      </span>
    </Tooltip>
  ) : null

  return (
    <Card
      className="prospect-campaign-header"
      styles={{ body: { padding: '12px 16px 10px' } }}
      style={{ width: '100%', borderRadius: 12, border: 'none', boxShadow: 'none' }}
    >
      <div className="prospect-campaign-header__layout">
        <div className="prospect-campaign-header__main">
          <div className="prospect-campaign-header__title-main">
            <Text strong style={{ fontSize: 18, lineHeight: 1.3 }}>
              {data.name}
            </Text>
            <Space size={[6, 4]} wrap>
              {isIcpSynced ? <Tag style={syncedIcpTagStyle}>Synced to ideal facility profile</Tag> : null}
              {hasReply ? <ReplyReceivedTag /> : null}
              {(data.tags || []).map((tag) => (
                <Tag key={tag} style={primaryTagStyle}>
                  {tag}
                </Tag>
              ))}
            </Space>
          </div>
          <div className="prospect-campaign-header__meta-band">
            <div className="prospect-campaign-header__fields">
              <Field label="Campaign type" className="prospect-campaign-header__field">
                <CampaignTypeTag accountCount={linkedAccountCount} />
              </Field>
              <Field label="Status" className="prospect-campaign-header__field">
                <Text style={displayStatus === CAMPAIGN_STATUS.FAILED ? { color: '#cf1322' } : undefined}>
                  {displayStatus}
                </Text>
              </Field>
              <Field label="Personalisation" className="prospect-campaign-header__field">
                <Text>{displayPersonalisation}</Text>
              </Field>
              <Field label="Started on" className="prospect-campaign-header__field">
                <Text>{formatCampaignDate(data.startedOn)}</Text>
              </Field>
              <Field label="Latest update" className="prospect-campaign-header__field prospect-campaign-header__field--wide">
                <Text ellipsis={{ tooltip: formatLatestUpdate(data.latestUpdate) }}>
                  {formatLatestUpdate(data.latestUpdate)}
                </Text>
              </Field>
            </div>
          </div>
        </div>
        {primaryAction || secondaryActions ? (
          <div className="prospect-campaign-header__title-actions">
            {addAccountButton ? (
              <div className="prospect-campaign-header__title-actions-top">{addAccountButton}</div>
            ) : null}
            <div className="prospect-campaign-header__title-actions-row">
              {secondaryActions}
              {primaryAction}
            </div>
          </div>
        ) : null}
      </div>

      {canOpenAddAccountModal ? (
        <AddAccountModal
          open={addAccountOpen}
          onClose={() => setAddAccountOpen(false)}
          onAdded={() => {
            onAccountAdded?.()
            setAddAccountOpen(false)
          }}
          projectId={projectId ?? data.projectId}
        />
      ) : null}
    </Card>
  )
}

export default CampaignHeader

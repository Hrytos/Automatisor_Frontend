import { useState } from 'react'
import { Card, Tag, Button, Space, Tooltip, Typography, Modal, message } from 'antd'
import {
  StarOutlined,
  StarFilled,
  UserAddOutlined,
  EditOutlined,
  InboxOutlined,
} from '@ant-design/icons'
import { primaryTagStyle, brandOrange, syncedIcpTagStyle } from './tagStyles.js'
import { CAMPAIGN_STATUS, isCohortArchived } from './lib/campaignBuilderState.js'
import { archiveProject } from './api/projects.js'
import AddAccountModal from './AddAccountModal.jsx'
import EditCohortPanel from './EditCohortPanel.jsx'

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

function Field({ label, children, style }) {
  return (
    <div style={{ minWidth: 0, ...style }}>
      <Text type="secondary" style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
        {label}
      </Text>
      {children}
    </div>
  )
}

function CampaignCard({
  campaign,
  projectId,
  cohortStatus,
  syncedToIcp = false,
  onAccountAdded,
  onCohortUpdated,
  onCohortArchived,
}) {
  const [addAccountOpen, setAddAccountOpen] = useState(false)
  const [editCohortOpen, setEditCohortOpen] = useState(false)
  const [starred, setStarred] = useState(false)
  const [following, setFollowing] = useState(false)
  const [archiving, setArchiving] = useState(false)

  const data = campaign || {
    name: 'Campaign',
    tags: [],
    team: [],
    status: 'Active',
    startedOn: null,
    latestUpdate: '',
  }

  const displayStatus = isCohortArchived(cohortStatus) ? CAMPAIGN_STATUS.ARCHIVED : data.status || cohortStatus || 'Active'
  const cohortArchived = isCohortArchived(displayStatus)

  const startedOn = formatCampaignDate(data.startedOn)
  const latestUpdate = formatLatestUpdate(data.latestUpdate)
  const isIcpSynced = Boolean(syncedToIcp || data.icpId)

  const handleArchiveCohort = () => {
    const pid = projectId ?? data.projectId
    if (!pid || cohortArchived || archiving) return
    Modal.confirm({
      title: 'Archive this campaign?',
      content: `Archive “${data.name}” and all account campaigns in it? It will be removed from the campaign list.`,
      okText: 'Archive',
      okButtonProps: { danger: true },
      onOk: async () => {
        setArchiving(true)
        try {
          const result = await archiveProject(pid)
          message.success('Campaign archived')
          onCohortUpdated?.({ status: result.status, latestUpdate: result.latestUpdate })
          onCohortArchived?.({ status: result.status, latestUpdate: result.latestUpdate })
        } catch (err) {
          message.error(err.message || 'Failed to archive campaign')
          throw err
        } finally {
          setArchiving(false)
        }
      },
    })
  }

  return (
    <Card
      styles={{ body: { padding: '16px 20px' } }}
      style={{ width: '100%', borderRadius: 12, border: 'none', boxShadow: 'none' }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: 16,
          marginBottom: 16,
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <Text strong style={{ fontSize: 18, lineHeight: 1.3 }}>
            {data.name}
          </Text>
          <Space size={[6, 4]} wrap>
            {syncedToIcp || data.icpId ? (
              <Tag style={syncedIcpTagStyle}>Synced to ideal facility profile</Tag>
            ) : null}
            {(data.tags || []).map((tag) => (
              <Tag key={tag} style={primaryTagStyle}>
                {tag}
              </Tag>
            ))}
          </Space>
        </div>
        <Space size={14} style={{ fontSize: 16, flexShrink: 0 }}>
          <Tooltip title="Star">
            {starred ? (
              <StarFilled style={{ cursor: 'pointer', color: brandOrange }} onClick={() => setStarred(false)} />
            ) : (
              <StarOutlined style={{ cursor: 'pointer' }} onClick={() => setStarred(true)} />
            )}
          </Tooltip>
          <Tooltip title="Follow">
            <UserAddOutlined
              style={{ cursor: 'pointer', color: following ? brandOrange : undefined }}
              onClick={() => setFollowing((prev) => !prev)}
            />
          </Tooltip>
          <Tooltip title="Edit">
            <EditOutlined style={{ cursor: cohortArchived ? 'not-allowed' : 'pointer', opacity: cohortArchived ? 0.4 : 1 }} onClick={() => !cohortArchived && setEditCohortOpen(true)} />
          </Tooltip>
          <Tooltip title={cohortArchived ? 'Archived' : 'Archive campaign'}>
            <InboxOutlined
              style={{
                cursor: cohortArchived ? 'default' : 'pointer',
                color: cohortArchived ? brandOrange : undefined,
                opacity: archiving ? 0.5 : 1,
              }}
              onClick={handleArchiveCohort}
            />
          </Tooltip>
        </Space>
      </div>

      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: '16px 28px',
          alignItems: 'flex-end',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '16px 28px', alignItems: 'flex-end', minWidth: 0, flex: 1 }}>
          <Field label="Team">
            <Text>{data.teamName || '—'}</Text>
          </Field>
          <Field label="Status">
            <Text style={displayStatus === CAMPAIGN_STATUS.FAILED ? { color: '#cf1322' } : undefined}>
              {displayStatus}
            </Text>
          </Field>
          <Field label="Started on">
            <Text>{startedOn}</Text>
          </Field>
          <Field label="Latest update" style={{ flex: '1 1 220px', maxWidth: 420 }}>
            <Text ellipsis={{ tooltip: latestUpdate }} style={{ maxWidth: '100%', display: 'block' }}>
              {latestUpdate}
            </Text>
          </Field>
        </div>
        {isIcpSynced || cohortArchived ? null : (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexShrink: 0 }}>
            <Button type="primary" onClick={() => setAddAccountOpen(true)}>
              + Add Account
            </Button>
          </div>
        )}
      </div>

      {isIcpSynced || cohortArchived ? null : (
        <AddAccountModal
          open={addAccountOpen}
          onClose={() => setAddAccountOpen(false)}
          onAdded={onAccountAdded}
          projectId={data.projectId}
        />
      )}
      <EditCohortPanel
        open={editCohortOpen}
        onClose={() => setEditCohortOpen(false)}
        campaign={data}
        projectId={projectId ?? data.projectId}
        onSaved={(updated) => onCohortUpdated?.(updated)}
      />
    </Card>
  )
}

export default CampaignCard

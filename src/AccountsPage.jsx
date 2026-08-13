import { useCallback, useEffect, useState } from 'react'
import { Typography, Table, Tag, Avatar, Space, Progress, Tooltip, Button, Spin, Alert, message } from 'antd'
import {
  FileTextOutlined,
  StarOutlined,
  StarFilled,
  UserAddOutlined,
  SyncOutlined,
  ArrowUpOutlined,
  ArrowDownOutlined,
} from '@ant-design/icons'
import { primaryTagStyle, circleTagStyle, brandOrange } from './tagStyles.js'
import { listAccounts } from './api/accounts.js'
import { computeAccountIcpFitPercent, listIcpSegments } from './api/icp.js'
import AddAccountModal from './AddAccountModal.jsx'
import Drawer from './AppDrawer.jsx'
import FacilitiesPanel from './FacilitiesPanel.jsx'
import AccountLevelSignalsPanel from './AccountLevelSignalsPanel.jsx'
import NotesPanel from './NotesPanel.jsx'
import AccountIcpFitPanel from './AccountIcpFitPanel.jsx'

const { Title, Text } = Typography

function EmptyCell() {
  return <span>-</span>
}

function SignalTags({ tags }) {
  if (!tags?.length) return <EmptyCell />
  const visible = tags.slice(0, 2)
  const overflow = tags.length - visible.length
  return (
    <Space orientation="vertical" size={6} style={{ alignItems: 'flex-start', width: '100%' }}>
      {visible.map((tag, i) => (
        <Tag
          key={`${i}-${tag}`}
          style={{
            ...primaryTagStyle,
            whiteSpace: 'normal',
            wordBreak: 'break-word',
            maxWidth: '100%',
            margin: 0,
            fontWeight: 400,
          }}
        >
          {tag}
        </Tag>
      ))}
      {overflow > 0 && <Tag style={circleTagStyle}>+{overflow}</Tag>}
    </Space>
  )
}

function FacilitiesCell({ row, onOpen }) {
  const count = row.facilitiesCount ?? 0
  if (count <= 0) return <EmptyCell />
  return (
    <span style={{ cursor: 'pointer' }} onClick={onOpen}>
      {count} found
    </span>
  )
}

function SortToggleIcon({ direction, onClick }) {
  const Icon = direction === 'asc' ? ArrowUpOutlined : ArrowDownOutlined
  return (
    <Icon
      style={{ cursor: 'pointer', marginLeft: 6, color: direction ? brandOrange : undefined }}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
    />
  )
}

function AccountActions({ onNotes }) {
  const [starred, setStarred] = useState(false)
  const [following, setFollowing] = useState(false)

  return (
    <Space size={14} style={{ fontSize: 16 }}>
      <Tooltip title="Notes">
        <FileTextOutlined style={{ cursor: 'pointer' }} onClick={onNotes} />
      </Tooltip>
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
    </Space>
  )
}

function AccountsPage({ onOpenFacilities, onOpenPeople, filter, onClearFilter }) {
  const [accounts, setAccounts] = useState([])
  const [segments, setSegments] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [addAccountOpen, setAddAccountOpen] = useState(false)
  const [panel, setPanel] = useState(null)
  const [icpFitSortDir, setIcpFitSortDir] = useState(null)

  const loadAccounts = useCallback(async () => {
    const [rows, segs] = await Promise.all([listAccounts(), listIcpSegments()])
    setSegments(segs)
    setAccounts(
      rows.map((row) => ({
        ...row,
        icpFit: computeAccountIcpFitPercent(row.id, segs, row.icpIds),
      })),
    )
  }, [])

  useEffect(() => {
    setLoading(true)
    setError(null)
    loadAccounts()
      .catch((err) => {
        console.error('Failed to load accounts', err)
        setError(err.message || 'Failed to load accounts')
      })
      .finally(() => setLoading(false))
  }, [loadAccounts])

  const handlePullFromCrm = () => {
    message.info('Feature coming soon')
  }

  const openPanel = (type, row) => setPanel({ type, row })
  const closePanel = () => setPanel(null)

  const toggleIcpFitSort = () => setIcpFitSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'))

  const matchingSegmentIds = (row) => {
    const names = segments
      .filter((seg) => (seg.matches || []).some((m) => m.abm_account_id === row.id || m.account_id === row.id))
      .filter((seg) => String(seg.fitment || '').toLowerCase() !== 'low')
      .map((seg) => seg.segment)
    return names
  }

  let sortedAccounts = accounts
  if (filter?.segment) {
    const seg = segments.find((s) => s.segment === filter.segment)
    const ids = new Set((seg?.matches || []).map((m) => m.abm_account_id || m.account_id).filter(Boolean))
    if (ids.size) sortedAccounts = sortedAccounts.filter((row) => ids.has(row.id))
  }
  if (icpFitSortDir) {
    const sign = icpFitSortDir === 'asc' ? -1 : 1
    sortedAccounts = [...sortedAccounts].sort((a, b) => sign * ((b.icpFit ?? -1) - (a.icpFit ?? -1)))
  }

  const columns = [
    {
      title: 'Account',
      dataIndex: 'name',
      key: 'account',
      render: (name, row) => (
        <Space size={8} align="center">
          {row.logo ? (
            <Avatar src={row.logo} shape="square" size={24} />
          ) : (
            <Avatar shape="square" size={24}>
              {(name || '?').charAt(0)}
            </Avatar>
          )}
          <span>{name}</span>
        </Space>
      ),
    },
    {
      title: 'Facilities',
      key: 'facilities',
      render: (_, row) => <FacilitiesCell row={row} onOpen={() => openPanel('facilities', row)} />,
    },
    {
      title: 'Account level Signals',
      dataIndex: 'accountLevelBuyingSignals',
      key: 'accountLevelSignals',
      render: (tags, row) => (
        <div style={{ cursor: tags?.length ? 'pointer' : 'default' }} onClick={() => tags?.length && openPanel('signals', row)}>
          <SignalTags tags={tags} />
        </div>
      ),
    },
    {
      title: (
        <span>
          ICP-Fit
          <SortToggleIcon direction={icpFitSortDir} onClick={toggleIcpFitSort} />
        </span>
      ),
      key: 'icpFit',
      render: (_, row) => {
        const icpFit = row.icpFit
        if (icpFit == null) return <EmptyCell />
        return (
          <Space size={8} align="center" style={{ cursor: 'pointer' }} onClick={() => openPanel('icpFit', row)}>
            <Progress
              percent={icpFit}
              steps={5}
              strokeColor={brandOrange}
              showInfo={false}
              style={{ minWidth: 100 }}
            />
            <Text>{icpFit}%</Text>
          </Space>
        )
      },
    },
    {
      title: 'People',
      key: 'people',
      render: (_, row) => {
        const count = row.peopleCount ?? row.people?.length ?? 0
        if (count <= 0) return <EmptyCell />
        return (
          <span style={{ cursor: 'pointer' }} onClick={() => onOpenPeople?.(row.name, matchingSegmentIds(row))}>
            {count}
          </span>
        )
      },
    },
    {
      title: 'Actions',
      key: 'actions',
      render: (_, row) => <AccountActions onNotes={() => openPanel('notes', row)} />,
    },
  ]

  const panelTitle =
    panel?.type === 'facilities' ? 'Facilities' :
    panel?.type === 'signals' ? 'Account level buying signals' :
    panel?.type === 'notes' ? 'Notes' :
    panel?.type === 'icpFit' ? (
      <Space size={8} align="center">
        {panel.row.logo ? (
          <Avatar src={panel.row.logo} shape="square" size={24} />
        ) : (
          <Avatar shape="square" size={24}>
            {(panel.row.name || '?').charAt(0)}
          </Avatar>
        )}
        <span>{panel.row.name}</span>
      </Space>
    ) : undefined

  return (
    <div>
      <Title level={3} style={{ marginBottom: 4 }}>
        Accounts
      </Title>
      <Text type="secondary" style={{ display: 'block', marginBottom: 24, maxWidth: 720 }}>
        Manage and track target accounts. Evaluate fitment to your solutions and plan actions on them.
      </Text>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 12, marginBottom: 12 }}>
        <Button type="primary" icon={<SyncOutlined />} onClick={handlePullFromCrm} style={{ width: 150 }}>
          Pull from CRM
        </Button>
        <Button type="primary" onClick={() => setAddAccountOpen(true)}>
          + Add Account
        </Button>
      </div>
      {filter && (
        <Tag color="blue" closable onClose={onClearFilter} style={{ marginBottom: 12 }}>
          ICP Segment: {filter.segment}
        </Tag>
      )}
      {loading ? (
        <Spin />
      ) : error ? (
        <Alert type="error" showIcon title={error} />
      ) : (
        <Table
          className="app-table-bordered"
          columns={columns}
          dataSource={sortedAccounts}
          rowKey="id"
          pagination={false}
          bordered
        />
      )}
      <AddAccountModal
        open={addAccountOpen}
        onClose={() => setAddAccountOpen(false)}
        onAdded={() => {
          loadAccounts().catch((err) => console.error('Failed to refresh accounts', err))
        }}
      />
      <Drawer open={!!panel} onClose={closePanel} title={panelTitle}>
        {panel?.type === 'facilities' && <FacilitiesPanel accountId={panel.row.id} />}
        {panel?.type === 'signals' && <AccountLevelSignalsPanel accountId={panel.row.id} />}
        {panel?.type === 'notes' && <NotesPanel accountId={panel.row.id} />}
        {panel?.type === 'icpFit' && (
          <AccountIcpFitPanel
            accountId={panel.row.id}
            onOpenFacilities={(segment) => onOpenFacilities?.(panel.row.name, segment)}
          />
        )}
      </Drawer>
    </div>
  )
}

export default AccountsPage

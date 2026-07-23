import { useState, useEffect, useCallback } from 'react'
import { Table, Tag, Avatar, Button, Progress, Space, Tooltip, Drawer, Typography, Spin, Alert } from 'antd'
import {
  FileTextOutlined,
  EditOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  InboxOutlined,
} from '@ant-design/icons'
import { pillTagStyle, avatarMaxStyle, circleTagStyle } from './tagStyles.js'
import { listAccounts, setAccountPaused } from './api/accounts.js'
import FacilitiesPanel from './FacilitiesPanel.jsx'
import AccountLevelSignalsPanel from './AccountLevelSignalsPanel.jsx'
import FacilityLevelSignalsPanel from './FacilityLevelSignalsPanel.jsx'
import PeoplePanel from './PeoplePanel.jsx'
import EngagementPanel from './EngagementPanel.jsx'
import NotesPanel from './NotesPanel.jsx'
import EditPanel from './EditPanel.jsx'
import { EngagementLevelSquare } from './engagementLevels.jsx'

const { Title, Text } = Typography

function EmptyCell() {
  return <span>-</span>
}

function EngagementProgress({ engagement }) {
  return (
    <Space orientation="vertical" size={6}>
      {engagement.engagementLevels && (
        <Space size={6}>
          {['high', 'medium', 'low'].map((level) => (
            <EngagementLevelSquare key={level} level={level} count={engagement.engagementLevels[level]} />
          ))}
        </Space>
      )}
      <Progress percent={engagement.progress} size="small" />
    </Space>
  )
}

function SignalTags({ tags }) {
  if (!tags?.length) return <EmptyCell />
  const visible = tags.slice(0, 3)
  const overflow = tags.length - visible.length
  return (
    <Space size={[8, 4]} wrap>
      {visible.map((tag) => (
        <Tag key={tag} style={pillTagStyle}>
          {tag}
        </Tag>
      ))}
      {overflow > 0 && <Tag style={circleTagStyle}>+{overflow}</Tag>}
    </Space>
  )
}

function AccountsTable({ refreshToken }) {
  const [accounts, setAccounts] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [panel, setPanel] = useState(null)

  const fetchAccounts = useCallback(() => {
    setLoading(true)
    listAccounts()
      .then(setAccounts)
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false))
  }, [])

  useEffect(() => {
    fetchAccounts()
  }, [fetchAccounts, refreshToken])

  const openPanel = (title, record) => setPanel({ title, record })
  const closePanel = () => {
    setPanel(null)
    fetchAccounts()
  }

  const clickableCell = (title, isClickable) => (record) => {
    if (!isClickable(record)) return {}
    return {
      onClick: () => openPanel(title, record),
      style: { cursor: 'pointer' },
    }
  }

  const columns = [
    {
      title: 'Accounts',
      dataIndex: 'name',
      key: 'accounts',
      width: 160,
      render: (name, record) => (
        <Space>
          {record.logo && <Avatar src={record.logo} shape="square" alt={name} />}
          <span>{name}</span>
        </Space>
      ),
    },
    {
      title: 'Facilities',
      key: 'facilities',
      width: 140,
      onCell: clickableCell('Facilities', () => true),
      render: (_, record) => {
        if (!record.facilities) return <EmptyCell />
        return <span>{record.facilities}</span>
      },
    },
    {
      title: 'Account level Buying Signals',
      key: 'accountLevelBuyingSignals',
      width: 340,
      onCell: clickableCell(
        'Account level buying signals',
        (record) => record.accountLevelBuyingSignals?.length > 0,
      ),
      render: (_, record) => <SignalTags tags={record.accountLevelBuyingSignals} />,
    },
    {
      title: 'Facility level Buying Signals',
      key: 'facilityLevelBuyingSignals',
      width: 340,
      onCell: clickableCell(
        'Facility level buying signals',
        (record) => record.facilityLevelBuyingSignals?.length > 0,
      ),
      render: (_, record) => <SignalTags tags={record.facilityLevelBuyingSignals} />,
    },
    {
      title: 'People',
      key: 'people',
      width: 130,
      onCell: clickableCell('People', (record) => record.people?.length > 0),
      render: (_, record) => {
        if (!record.people?.length) return <EmptyCell />
        return (
          <Avatar.Group max={{ count: 2, style: avatarMaxStyle }}>
            {record.people.map((person, i) => (
              <Avatar
                key={i}
                style={{ backgroundColor: person.background || '#fa8c16', color: person.color || '#fff' }}
              >
                {person.label}
              </Avatar>
            ))}
          </Avatar.Group>
        )
      },
    },
    {
      title: 'Engagement',
      key: 'engagement',
      width: 150,
      onCell: clickableCell('Engagement', (record) => record.engagement != null || record.engagement_heatmap != null),
      render: (_, record) => {
        if (!record.engagement) return <EmptyCell />
        return <EngagementProgress engagement={record.engagement} />
      },
    },
    {
      title: 'Actions',
      key: 'actions',
      width: 130,
      render: (_, record) => (
        <Space size="middle" style={{ fontSize: 16 }}>
          {record.paused ? (
            <Tooltip title="Resume">
              <PlayCircleOutlined
                style={{ cursor: 'pointer' }}
                onClick={async () => {
                  await setAccountPaused(record.id, false)
                  setAccounts((prev) => prev.map((a) => (a.id === record.id ? { ...a, paused: false } : a)))
                }}
              />
            </Tooltip>
          ) : (
            <Tooltip title="Pause">
              <PauseCircleOutlined
                style={{ cursor: 'pointer' }}
                onClick={async () => {
                  await setAccountPaused(record.id, true)
                  setAccounts((prev) => prev.map((a) => (a.id === record.id ? { ...a, paused: true } : a)))
                }}
              />
            </Tooltip>
          )}
          <Tooltip title="Notes">
            <FileTextOutlined style={{ cursor: 'pointer' }} onClick={() => openPanel('Notes', record)} />
          </Tooltip>
          <Tooltip title="Edit">
            <EditOutlined style={{ cursor: 'pointer' }} onClick={() => openPanel('Edit', record)} />
          </Tooltip>
          <Tooltip title="Archive">
            <InboxOutlined style={{ cursor: 'pointer' }} />
          </Tooltip>
        </Space>
      ),
    },
  ]

  if (error) {
    return <Alert type="error" message="Failed to load accounts" description={error} />
  }

  return (
    <>
      <Table
        columns={columns}
        dataSource={accounts}
        rowKey="id"
        tableLayout="fixed"
        loading={loading}
      />
      <Drawer styles={{ wrapper: { width: '75%' } }} open={!!panel} onClose={closePanel} title={panel?.title}>
        {panel && (
          <Space orientation="vertical" size={16} style={{ width: '100%' }}>
            {panel.title === 'Facilities' ? (
              <FacilitiesPanel accountId={panel.record.id} />
            ) : panel.title === 'Account level buying signals' ? (
              <AccountLevelSignalsPanel accountId={panel.record.id} />
            ) : panel.title === 'Facility level buying signals' ? (
              <FacilityLevelSignalsPanel accountId={panel.record.id} />
            ) : panel.title === 'People' ? (
              <PeoplePanel accountId={panel.record.id} />
            ) : panel.title === 'Engagement' ? (
              <EngagementPanel heatmap={panel.record.engagement_heatmap} />
            ) : panel.title === 'Notes' ? (
              <NotesPanel accountId={panel.record.id} />
            ) : panel.title === 'Edit' ? (
              <EditPanel record={panel.record} />
            ) : (
              <Title level={5} style={{ margin: 0 }}>
                {panel.record.name}
              </Title>
            )}
          </Space>
        )}
      </Drawer>
    </>
  )
}

export default AccountsTable

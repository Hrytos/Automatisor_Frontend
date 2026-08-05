import { useState } from 'react'
import { Typography, Table, Tag, Avatar, Space, Progress, Tooltip, Button } from 'antd'
import {
  LoadingOutlined,
  FileTextOutlined,
  StarOutlined,
  StarFilled,
  UserAddOutlined,
  SyncOutlined,
} from '@ant-design/icons'
import { primaryTagStyle, circleTagStyle, brandOrange } from './tagStyles.js'
import { accountsDirectory } from './accountsDirectory.js'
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
  const [state, setState] = useState(row.facilitiesState)
  const [count] = useState(row.facilitiesCount ?? 3)

  if (state === 'find') {
    return (
      <Tag
        style={{ ...primaryTagStyle, cursor: 'pointer' }}
        onClick={() => {
          setState('finding')
          setTimeout(() => setState('found'), 1800)
        }}
      >
        Find
      </Tag>
    )
  }
  if (state === 'finding') {
    return (
      <Tag style={{ ...primaryTagStyle, cursor: 'default' }} icon={<LoadingOutlined spin />}>
        Finding
      </Tag>
    )
  }
  return (
    <span style={{ cursor: 'pointer' }} onClick={onOpen}>
      {count} found
    </span>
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

function AccountsPage() {
  const [pulling, setPulling] = useState(false)
  const [addAccountOpen, setAddAccountOpen] = useState(false)
  const [panel, setPanel] = useState(null)

  const handlePullFromCrm = () => {
    setPulling(true)
    setTimeout(() => setPulling(false), 2000)
  }

  const openPanel = (type, row) => setPanel({ type, row })
  const closePanel = () => setPanel(null)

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
              {name.charAt(0)}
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
      dataIndex: 'accountLevelSignals',
      key: 'accountLevelSignals',
      render: (tags, row) => (
        <div style={{ cursor: 'pointer' }} onClick={() => openPanel('signals', row)}>
          <SignalTags tags={tags} />
        </div>
      ),
    },
    {
      title: 'ICP-Fit',
      dataIndex: 'icpFit',
      key: 'icpFit',
      render: (icpFit, row) => (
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
      ),
    },
    {
      title: 'People',
      dataIndex: 'people',
      key: 'people',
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
            {panel.row.name.charAt(0)}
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
        <Button
          type="primary"
          icon={!pulling ? <SyncOutlined /> : undefined}
          loading={pulling}
          onClick={handlePullFromCrm}
          style={{ width: 150 }}
        >
          {pulling ? 'Pulling' : 'Pull from CRM'}
        </Button>
        <Button type="primary" onClick={() => setAddAccountOpen(true)}>
          + Add Account
        </Button>
      </div>
      <Table
        className="app-table-bordered"
        columns={columns}
        dataSource={accountsDirectory}
        rowKey="key"
        pagination={false}
        bordered
      />
      <AddAccountModal open={addAccountOpen} onClose={() => setAddAccountOpen(false)} />
      <Drawer open={!!panel} onClose={closePanel} title={panelTitle}>
        {panel?.type === 'facilities' && <FacilitiesPanel accountId={panel.row.key} />}
        {panel?.type === 'signals' && <AccountLevelSignalsPanel accountId={panel.row.key} />}
        {panel?.type === 'notes' && <NotesPanel accountId={panel.row.key} />}
        {panel?.type === 'icpFit' && <AccountIcpFitPanel />}
      </Drawer>
    </div>
  )
}

export default AccountsPage

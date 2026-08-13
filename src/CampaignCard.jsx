import { useState } from 'react'
import { Card, Tag, Avatar, Button, Space, Tooltip, Typography } from 'antd'
import {
  StarOutlined,
  StarFilled,
  UserAddOutlined,
  EditOutlined,
  InboxOutlined,
  CaretRightFilled,
  PauseOutlined,
} from '@ant-design/icons'
import { primaryTagStyle, avatarMaxStyle, brandOrange } from './tagStyles.js'
import AddAccountModal from './AddAccountModal.jsx'
import EditCohortPanel from './EditCohortPanel.jsx'

const { Text } = Typography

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

function CampaignCard({ campaign, onAccountAdded }) {
  const [addAccountOpen, setAddAccountOpen] = useState(false)
  const [editCohortOpen, setEditCohortOpen] = useState(false)
  const [cohortPaused, setCohortPaused] = useState(false)
  const [starred, setStarred] = useState(false)
  const [following, setFollowing] = useState(false)
  const [archived, setArchived] = useState(false)

  const data = campaign || {
    name: 'Campaign',
    tags: [],
    team: [],
    status: 'Active',
    startedOn: null,
    latestUpdate: '',
  }

  const startedOn = data.startedOn
    ? new Date(data.startedOn).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
    : '-'

  const team = data.team?.length
    ? data.team
    : [{ name: 'Team', label: 'T', background: '#fa8c16', color: '#fff' }]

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
            <EditOutlined style={{ cursor: 'pointer' }} onClick={() => setEditCohortOpen(true)} />
          </Tooltip>
          <Tooltip title="Archive">
            <InboxOutlined
              style={{ cursor: 'pointer', color: archived ? brandOrange : undefined }}
              onClick={() => setArchived((prev) => !prev)}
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
            <Avatar.Group max={{ count: 3, style: avatarMaxStyle }}>
              {team.map((person, i) =>
                person.src ? (
                  <Avatar key={i} src={person.src} />
                ) : (
                  <Avatar
                    key={i}
                    style={{ backgroundColor: person.background || '#fa8c16', color: person.color || '#fff' }}
                  >
                    {person.label || (person.name || '?').charAt(0)}
                  </Avatar>
                ),
              )}
            </Avatar.Group>
          </Field>
          <Field label="Status">
            <Text>{data.status}</Text>
          </Field>
          <Field label="Started on">
            <Text>{startedOn}</Text>
          </Field>
          <Field label="Latest update" style={{ flex: '1 1 220px', maxWidth: 420 }}>
            <Text ellipsis={{ tooltip: data.latestUpdate }} style={{ maxWidth: '100%', display: 'block' }}>
              {data.latestUpdate || '—'}
            </Text>
          </Field>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexShrink: 0 }}>
          <Button
            type="primary"
            icon={cohortPaused ? <CaretRightFilled /> : <PauseOutlined />}
            onClick={() => setCohortPaused((prev) => !prev)}
          >
            {cohortPaused ? 'Resume Cohort' : 'Pause Cohort'}
          </Button>
          <Button type="primary" onClick={() => setAddAccountOpen(true)}>
            + Add Account
          </Button>
        </div>
      </div>

      <AddAccountModal open={addAccountOpen} onClose={() => setAddAccountOpen(false)} onAdded={onAccountAdded} />
      <EditCohortPanel open={editCohortOpen} onClose={() => setEditCohortOpen(false)} campaign={data} />
    </Card>
  )
}

export default CampaignCard

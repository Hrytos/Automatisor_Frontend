import { useState } from 'react'
import { Card, Tag, Avatar, Button, Space, Tooltip, Typography } from 'antd'
import {
  StarOutlined,
  UserAddOutlined,
  EditOutlined,
  InboxOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
} from '@ant-design/icons'
import { pillTagStyle, avatarMaxStyle } from './tagStyles.js'
import AddAccountModal from './AddAccountModal.jsx'
import { campaign } from './campaign.js'

const { Text } = Typography

function Field({ label, children }) {
  return (
    <Space orientation="vertical" size={2}>
      <Text type="secondary" style={{ fontSize: 12 }}>
        {label}
      </Text>
      {children}
    </Space>
  )
}

function CampaignCard({ onAccountAdded }) {
  const [addAccountOpen, setAddAccountOpen] = useState(false)
  const [cohortPaused, setCohortPaused] = useState(false)

  const startedOn = campaign.startedOn
    ? new Date(campaign.startedOn).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
    : '-'

  return (
    <Card style={{ width: '100%', marginBottom: 24 }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 16,
        }}
      >
        <Space size={12}>
          <Text strong style={{ fontSize: 16 }}>
            {campaign.name}
          </Text>
          <Space size={[8, 4]} wrap>
            {campaign.tags.map((tag) => (
              <Tag key={tag} style={pillTagStyle}>
                {tag}
              </Tag>
            ))}
          </Space>
        </Space>
        <Space size="middle" style={{ fontSize: 16 }}>
          <Tooltip title="Star">
            <StarOutlined style={{ cursor: 'pointer' }} />
          </Tooltip>
          <Tooltip title="Follow">
            <UserAddOutlined style={{ cursor: 'pointer' }} />
          </Tooltip>
          <Tooltip title="Edit">
            <EditOutlined style={{ cursor: 'pointer' }} />
          </Tooltip>
          <Tooltip title="Archive">
            <InboxOutlined style={{ cursor: 'pointer' }} />
          </Tooltip>
        </Space>
      </div>

      <div style={{ display: 'flex', gap: 48, alignItems: 'flex-start' }}>
        <Field label="Team">
          <Avatar.Group max={{ count: 3, style: avatarMaxStyle }}>
            {campaign.team.map((person, i) =>
              person.src ? (
                <Avatar key={i} src={person.src} />
              ) : (
                <Avatar
                  key={i}
                  style={{ backgroundColor: person.background || '#fa8c16', color: person.color || '#fff' }}
                >
                  {person.label}
                </Avatar>
              ),
            )}
          </Avatar.Group>
        </Field>
        <Field label="Status">
          <Text>{campaign.status}</Text>
        </Field>
        <Field label="Started on">
          <Text>{startedOn}</Text>
        </Field>
        <Field label="Latest update">
          <Text>{campaign.latestUpdate}</Text>
        </Field>

        <div style={{ paddingTop: 20 }}>
          <Tag
            style={{ ...pillTagStyle, cursor: 'pointer' }}
            icon={cohortPaused ? <PlayCircleOutlined /> : <PauseCircleOutlined />}
            onClick={() => setCohortPaused((prev) => !prev)}
          >
            {cohortPaused ? 'Resume Cohort' : 'Pause Cohort'}
          </Tag>
        </div>
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
        <Button type="primary" onClick={() => setAddAccountOpen(true)}>
          + Add Account
        </Button>
      </div>

      <AddAccountModal open={addAccountOpen} onClose={() => setAddAccountOpen(false)} onAdded={onAccountAdded} />
    </Card>
  )
}

export default CampaignCard

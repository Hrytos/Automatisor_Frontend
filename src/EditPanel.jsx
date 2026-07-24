import { useEffect, useState } from 'react'
import {
  Tabs,
  Input,
  InputNumber,
  Button,
  Select,
  Card,
  Avatar,
  Space,
  Typography,
  Tooltip,
  Timeline,
  Descriptions,
  Spin,
  Alert,
} from 'antd'
import {
  ReloadOutlined,
  EditOutlined,
  LikeOutlined,
  DislikeOutlined,
  InfoCircleOutlined,
  MailOutlined,
  ClockCircleOutlined,
} from '@ant-design/icons'
import { avatarMaxStyle } from './tagStyles.js'
import { listPeople } from './api/people.js'
import { getMessagingContent } from './api/messaging.js'
import { listCampaignSequence, updateSequenceDays } from './api/sequence.js'
import { setAccountGoal } from './api/accounts.js'

const { TextArea } = Input
const { Text } = Typography

const DEPARTMENTS = ['Fulfillment', 'Distribution', 'Operations', 'IT', 'HR', 'C-Suite']
const SENIORITIES = ['C-Suite', 'Functional Leadership', 'Mid-level Management', 'Execution']

function MessagingCard({ title, text }) {
  return (
    <Card title={title} size="small">
      <div>
        <Text>{text}</Text>
      </div>
      <div style={{ marginTop: 16 }}>
        <Space size={12} style={{ fontSize: 13 }}>
          <Tooltip title="Regenerate">
            <ReloadOutlined />
          </Tooltip>
          <Tooltip title="Edit">
            <EditOutlined />
          </Tooltip>
          <Tooltip title="Helpful">
            <LikeOutlined />
          </Tooltip>
          <Tooltip title="Not helpful">
            <DislikeOutlined />
          </Tooltip>
          <Tooltip title="Info">
            <InfoCircleOutlined />
          </Tooltip>
        </Space>
      </div>
    </Card>
  )
}

function DepartmentAvatars({ people }) {
  if (!people.length) return null
  return (
    <Avatar.Group max={{ count: 3, style: avatarMaxStyle }}>
      {people.map((person) => (
        <Avatar key={person.key}>{person.name.charAt(0)}</Avatar>
      ))}
    </Avatar.Group>
  )
}

function EmailCard({ subject, body }) {
  return (
    <Card size="small" style={{ width: 420, border: '1px solid #d9d9d9' }}>
      <Space orientation="vertical" size={8} style={{ width: '100%' }}>
        <div>
          <Text type="secondary" style={{ fontSize: 12 }}>
            Subject
          </Text>
          <div>
            <Text strong>{subject}</Text>
          </div>
        </div>
        <div>
          <Text type="secondary" style={{ fontSize: 12 }}>
            Body
          </Text>
          <div style={{ whiteSpace: 'pre-line' }}>
            <Text>{body}</Text>
          </div>
        </div>
      </Space>
      <div style={{ marginTop: 16 }}>
        <Space size={12} style={{ fontSize: 13 }}>
          <Tooltip title="Regenerate">
            <ReloadOutlined />
          </Tooltip>
          <Tooltip title="Edit">
            <EditOutlined />
          </Tooltip>
          <Tooltip title="Helpful">
            <LikeOutlined />
          </Tooltip>
          <Tooltip title="Not helpful">
            <DislikeOutlined />
          </Tooltip>
        </Space>
      </div>
    </Card>
  )
}

function WaitCard({ waitKey, days, onChange }) {
  return (
    <Card size="small" style={{ width: 420 }}>
      <Space size={6} align="center">
        <Text>Wait</Text>
        <InputNumber
          min={1}
          max={30}
          size="small"
          value={days}
          onChange={(value) => onChange(waitKey, value)}
          style={{ width: 60 }}
        />
        <Text>business days</Text>
      </Space>
    </Card>
  )
}

function EditPanel({ record }) {
  const [activeTab, setActiveTab] = useState('goals')
  const [goal, setGoal] = useState(record.goal ?? '')
  const [departmentFilter, setDepartmentFilter] = useState('All')
  const [campaignDepartment, setCampaignDepartment] = useState(DEPARTMENTS[0])
  const [campaignSeniority, setCampaignSeniority] = useState(SENIORITIES[1])

  const [people, setPeople] = useState([])
  const [messagingContent, setMessagingContent] = useState({})
  const [sequence, setSequence] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  useEffect(() => {
    Promise.all([listPeople(record.id), getMessagingContent(record.id), listCampaignSequence(record.id)])
      .then(([fetchedPeople, fetchedMessaging, fetchedSequence]) => {
        setPeople(Array.isArray(fetchedPeople) ? fetchedPeople : [])
        setMessagingContent(fetchedMessaging && typeof fetchedMessaging === 'object' ? fetchedMessaging : {})
        setSequence(Array.isArray(fetchedSequence) ? fetchedSequence : [])
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false))
  }, [record.id])

  const handleWaitChange = async (key, days) => {
    setSequence((prev) => prev.map((node) => (node.key === key ? { ...node, days } : node)))
    try {
      await updateSequenceDays(record.id, key, days)
    } catch (err) {
      console.error('Failed to update sequence days', err)
    }
  }

  const handleGoalBlur = async () => {
    try {
      await setAccountGoal(record.id, goal)
    } catch (err) {
      console.error('Failed to save goal', err)
    }
  }

  const departments = departmentFilter === 'All' ? DEPARTMENTS : [departmentFilter]

  const targetedPeople = people.filter((p) => p.isTarget)
  const campaignRecipients = targetedPeople.filter(
    (p) => p.department === campaignDepartment && p.seniority === campaignSeniority,
  )

  const emailCount = sequence.filter((n) => n.type === 'email').length
  const totalDays = sequence.filter((n) => n.type === 'wait').reduce((sum, n) => sum + (n.days ?? 0), 0)

  if (loading) return <Spin />
  if (error) return <Alert type="error" message={error} />

  const items = [
    {
      key: 'goals',
      label: 'Goals',
      children: (
        <Space orientation="vertical" size={16} style={{ width: '100%' }}>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <Button type="primary" onClick={() => setActiveTab('messaging')}>
              Formulate Messaging
            </Button>
          </div>
          <div>
            <Text strong style={{ display: 'block', marginBottom: 8 }}>
              Campaign Goal
            </Text>
            <TextArea
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              onBlur={handleGoalBlur}
              placeholder="Describe the goal for this campaign"
              autoSize={{ minRows: 10, maxRows: 16 }}
            />
          </div>
        </Space>
      ),
    },
    {
      key: 'messaging',
      label: 'Messaging',
      children: (
        <Space orientation="vertical" size={24} style={{ width: '100%' }}>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <Button type="primary">Create Campaign</Button>
          </div>

          <Space size={8}>
            <Text strong>Department</Text>
            <Select
              value={departmentFilter}
              onChange={setDepartmentFilter}
              style={{ minWidth: 180 }}
              options={[{ value: 'All', label: 'All' }, ...DEPARTMENTS.map((d) => ({ value: d, label: d }))]}
            />
          </Space>

          {departments.map((department) => {
            const content = messagingContent[department]
            if (!content) return null
            return (
              <Card
                key={department}
                title={<Text style={{ color: '#1677ff', fontSize: 18 }}>{department}</Text>}
                extra={<DepartmentAvatars people={people.filter((p) => p.department === department)} />}
                style={{ background: '#f0f5ff', border: '1px solid #d6e4ff' }}
              >
                <Space orientation="vertical" size={16} style={{ width: '100%' }}>
                  <MessagingCard title="Relevant Insights" text={content.insights} />
                  <MessagingCard title="Messaging Strategy" text={content.strategy} />
                  <MessagingCard title="Campaign Recommendations" text={content.recommendations} />
                </Space>
              </Card>
            )
          })}
        </Space>
      ),
    },
    {
      key: 'campaign',
      label: 'Campaign',
      children: (
        <Space orientation="vertical" size={24} style={{ width: '100%' }}>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <Button type="primary">Launch Campaign</Button>
          </div>

          <Space size="middle">
            <Space size={8}>
              <Text strong>Department</Text>
              <Select
                value={campaignDepartment}
                onChange={setCampaignDepartment}
                style={{ minWidth: 180 }}
                options={DEPARTMENTS.map((d) => ({ value: d, label: d }))}
              />
            </Space>
            <Space size={8}>
              <Text strong>Seniority</Text>
              <Select
                value={campaignSeniority}
                onChange={setCampaignSeniority}
                style={{ minWidth: 200 }}
                options={SENIORITIES.map((s) => ({ value: s, label: s }))}
              />
            </Space>
          </Space>

          <Card title="Summary">
            <div style={{ border: '1px solid #d9d9d9', borderRadius: 8 }}>
              <Descriptions
                column={1}
                size="small"
                bordered
                styles={{ label: { width: '1%', whiteSpace: 'nowrap' } }}
              >
                <Descriptions.Item label="Messaging Strategy">
                  {messagingContent[campaignDepartment]?.strategy ?? '-'}
                </Descriptions.Item>
                <Descriptions.Item label="Recipients">
                  {campaignRecipients.length ? (
                    <DepartmentAvatars people={campaignRecipients} />
                  ) : (
                    <Text type="secondary">-</Text>
                  )}
                </Descriptions.Item>
                <Descriptions.Item label="Number of days">{totalDays}</Descriptions.Item>
                <Descriptions.Item label="Number of emails">{emailCount}</Descriptions.Item>
              </Descriptions>
            </div>
          </Card>

          <Card title="Sequence">
            <Timeline
              items={sequence.map((node) => ({
                key: node.key,
                icon:
                  node.type === 'email' ? (
                    <MailOutlined style={{ fontSize: 16 }} />
                  ) : (
                    <ClockCircleOutlined style={{ fontSize: 16 }} />
                  ),
                content:
                  node.type === 'email' ? (
                    <EmailCard subject={node.subject} body={node.body} />
                  ) : (
                    <WaitCard waitKey={node.key} days={node.days} onChange={handleWaitChange} />
                  ),
              }))}
            />
          </Card>
        </Space>
      ),
    },
  ]

  return <Tabs activeKey={activeTab} onChange={setActiveTab} items={items} />
}

export default EditPanel

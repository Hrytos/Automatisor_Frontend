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
  message,
  Tag,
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
import { avatarMaxStyle, pillTagStyle } from './tagStyles.js'
import { listPeople } from './api/people.js'
import { getMessagingContent } from './api/messaging.js'
import {
  listCampaignSequence,
  listCreatedCampaigns,
  createAccountCampaign,
  updateSequenceDays,
  getSequenceForSegment,
} from './api/sequence.js'
import { setAccountGoal } from './api/accounts.js'

const { TextArea } = Input
const { Text, Title } = Typography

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
        <Tooltip key={person.key} title={person.name}>
          <Avatar>{person.name?.charAt(0) || '?'}</Avatar>
        </Tooltip>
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

function WaitCard({ waitKey, days, onChange, readOnly = false }) {
  return (
    <Card size="small" style={{ width: 420 }}>
      <Space size={6} align="center">
        <Text>Wait</Text>
        <InputNumber
          min={1}
          max={30}
          size="small"
          value={days}
          disabled={readOnly}
          onChange={(value) => onChange?.(waitKey, value)}
          style={{ width: 60 }}
        />
        <Text>business days</Text>
      </Space>
    </Card>
  )
}

function CampaignSummary({ strategy, recipients, totalDays, emailCount }) {
  return (
    <Card title="Summary">
      <div style={{ border: '1px solid #d9d9d9', borderRadius: 8 }}>
        <Descriptions
          column={1}
          size="small"
          bordered
          styles={{ label: { width: '1%', whiteSpace: 'nowrap' } }}
        >
          <Descriptions.Item label="Messaging Strategy">{strategy || '-'}</Descriptions.Item>
          <Descriptions.Item label="Recipients">
            {recipients.length ? (
              <Space size={12} align="center">
                <span style={{ display: 'inline-flex', lineHeight: 1, paddingRight: 4 }}>
                  <DepartmentAvatars people={recipients} />
                </span>
                <Text type="secondary">{recipients.length} targeted</Text>
              </Space>
            ) : (
              <Text type="secondary">No Target people for this department + seniority</Text>
            )}
          </Descriptions.Item>
          <Descriptions.Item label="Number of days">{totalDays}</Descriptions.Item>
          <Descriptions.Item label="Number of emails">{emailCount}</Descriptions.Item>
        </Descriptions>
      </div>
    </Card>
  )
}

function SequencePreview({ sequence, readOnly, onWaitChange }) {
  return (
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
              <WaitCard
                waitKey={node.key}
                days={node.days}
                readOnly={readOnly}
                onChange={onWaitChange}
              />
            ),
        }))}
      />
    </Card>
  )
}

function EditPanel({ record }) {
  const [activeTab, setActiveTab] = useState('goals')
  const [goal, setGoal] = useState(record.goal ?? '')
  const [departmentFilter, setDepartmentFilter] = useState('All')
  const [campaignDepartment, setCampaignDepartment] = useState(DEPARTMENTS[0])
  const [campaignSeniority, setCampaignSeniority] = useState(SENIORITIES[1])
  const [composerOpen, setComposerOpen] = useState(false)

  const [people, setPeople] = useState([])
  const [messagingContent, setMessagingContent] = useState({})
  const [sequence, setSequence] = useState([])
  const [createdCampaigns, setCreatedCampaigns] = useState([])
  const [selectedCampaignKey, setSelectedCampaignKey] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [creating, setCreating] = useState(false)

  useEffect(() => {
    Promise.all([
      listPeople(record.id),
      getMessagingContent(record.id),
      listCampaignSequence(record.id),
      listCreatedCampaigns(record.id),
    ])
      .then(([fetchedPeople, fetchedMessaging, fetchedSequence, fetchedCampaigns]) => {
        setPeople(fetchedPeople)
        setMessagingContent(fetchedMessaging)
        setSequence(fetchedSequence)
        setCreatedCampaigns(fetchedCampaigns)
        if (fetchedCampaigns.length) {
          setSelectedCampaignKey(fetchedCampaigns[fetchedCampaigns.length - 1].key)
        }
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false))
  }, [record.id])

  // While composing, load sequence for selected department + seniority
  useEffect(() => {
    if (!composerOpen || loading) return
    let cancelled = false
    getSequenceForSegment(record.id, campaignDepartment, campaignSeniority)
      .then((nodes) => {
        if (!cancelled && Array.isArray(nodes)) setSequence(nodes)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [record.id, campaignDepartment, campaignSeniority, composerOpen, loading])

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

  const openComposer = () => {
    if (departmentFilter !== 'All') setCampaignDepartment(departmentFilter)
    setComposerOpen(true)
  }

  const closeComposer = () => setComposerOpen(false)

  const departments = departmentFilter === 'All' ? DEPARTMENTS : [departmentFilter]

  const targetedPeople = people.filter((p) => p.isTarget)
  const campaignRecipients = targetedPeople.filter(
    (p) => p.department === campaignDepartment && p.seniority === campaignSeniority,
  )

  const selectedCampaign =
    createdCampaigns.find((c) => c.key === selectedCampaignKey) ?? createdCampaigns[0] ?? null

  const handleCreateCampaign = async () => {
    if (!campaignRecipients.length) {
      message.warning('No Target people for this department and seniority')
      return
    }
    setCreating(true)
    try {
      const created = await createAccountCampaign(record.id, {
        department: campaignDepartment,
        seniority: campaignSeniority,
        recipients: campaignRecipients,
        sequence,
        strategy: messagingContent[campaignDepartment]?.strategy ?? '',
        goal,
      })
      setCreatedCampaigns((prev) => [
        ...prev.filter(
          (c) => !(c.department === created.department && c.seniority === created.seniority),
        ),
        created,
      ])
      setSelectedCampaignKey(created.key)
      setComposerOpen(false)
      setActiveTab('campaign')
      message.success(`Campaign created: ${created.name}`)
    } catch (err) {
      message.error(err.message || 'Failed to create campaign')
    } finally {
      setCreating(false)
    }
  }

  const draftEmailCount = sequence.filter((n) => n.type === 'email').length
  const draftTotalDays = sequence
    .filter((n) => n.type === 'wait')
    .reduce((sum, n) => sum + (n.days ?? 0), 0)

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
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            {composerOpen ? (
              <Button onClick={closeComposer}>Back to messaging</Button>
            ) : (
              <Button type="primary" onClick={openComposer}>
                Create Campaign
              </Button>
            )}
          </div>

          {composerOpen ? (
            <Card
              title={
                <Title level={5} style={{ margin: 0 }}>
                  Create campaign
                </Title>
              }
              style={{ background: '#fafafa', border: '1px solid #d9d9d9' }}
            >
              <Space orientation="vertical" size={24} style={{ width: '100%' }}>
                <Space size="middle" wrap>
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
                  <Button
                    type="primary"
                    loading={creating}
                    disabled={!campaignRecipients.length}
                    onClick={handleCreateCampaign}
                  >
                    Create Campaign
                  </Button>
                </Space>

                <CampaignSummary
                  strategy={messagingContent[campaignDepartment]?.strategy ?? '-'}
                  recipients={campaignRecipients}
                  totalDays={draftTotalDays}
                  emailCount={draftEmailCount}
                />

                <SequencePreview
                  sequence={sequence}
                  readOnly={false}
                  onWaitChange={handleWaitChange}
                />
              </Space>
            </Card>
          ) : (
            <>
              <Space size={8}>
                <Text strong>Department</Text>
                <Select
                  value={departmentFilter}
                  onChange={setDepartmentFilter}
                  style={{ minWidth: 180 }}
                  options={[
                    { value: 'All', label: 'All' },
                    ...DEPARTMENTS.map((d) => ({ value: d, label: d })),
                  ]}
                />
              </Space>

              {departments.map((department) => {
                const content = messagingContent[department]
                if (!content) return null
                return (
                  <Card
                    key={department}
                    title={<Text style={{ color: '#1677ff', fontSize: 18 }}>{department}</Text>}
                    extra={
                      <DepartmentAvatars people={people.filter((p) => p.department === department)} />
                    }
                    style={{ background: '#f0f5ff', border: '1px solid #d6e4ff' }}
                  >
                    <Space orientation="vertical" size={16} style={{ width: '100%' }}>
                      <MessagingCard title="Relevant Insights" text={content.insights} />
                      <MessagingCard title="Messaging Strategy" text={content.strategy} />
                      <MessagingCard
                        title="Campaign Recommendations"
                        text={content.recommendations}
                      />
                    </Space>
                  </Card>
                )
              })}
            </>
          )}
        </Space>
      ),
    },
    {
      key: 'campaign',
      label: 'Campaign',
      children: (
        <Space orientation="vertical" size={24} style={{ width: '100%' }}>
          {!createdCampaigns.length ? (
            <Alert
              type="info"
              showIcon
              message="No campaigns yet"
              description="Go to Messaging and click Create Campaign to build one for a department and seniority."
              action={
                <Button size="small" type="primary" onClick={() => setActiveTab('messaging')}>
                  Go to Messaging
                </Button>
              }
            />
          ) : (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <Space size={8}>
                  <Text strong>Campaign</Text>
                  <Select
                    value={selectedCampaign?.key}
                    onChange={setSelectedCampaignKey}
                    style={{ minWidth: 280 }}
                    options={createdCampaigns.map((c) => ({
                      value: c.key,
                      label: c.name,
                    }))}
                  />
                </Space>
                {selectedCampaign && (
                  <Space size={8}>
                    <Tag style={pillTagStyle}>{selectedCampaign.department}</Tag>
                    <Tag style={pillTagStyle}>{selectedCampaign.seniority}</Tag>
                    <Tag style={pillTagStyle}>{selectedCampaign.status}</Tag>
                  </Space>
                )}
              </div>

              {selectedCampaign && (
                <>
                  <CampaignSummary
                    strategy={selectedCampaign.strategy}
                    recipients={selectedCampaign.recipients ?? []}
                    totalDays={selectedCampaign.totalDays}
                    emailCount={selectedCampaign.emailCount}
                  />
                  <SequencePreview
                    sequence={selectedCampaign.sequence ?? []}
                    readOnly
                  />
                </>
              )}
            </>
          )}
        </Space>
      ),
    },
  ]

  return <Tabs activeKey={activeTab} onChange={setActiveTab} items={items} />
}

export default EditPanel

import { useEffect, useRef, useState } from 'react'
import {
  Tabs,
  Input,
  Button,
  Select,
  Slider,
  Switch,
  Card,
  Avatar,
  Space,
  Typography,
  Tooltip,
  Descriptions,
  Spin,
  Alert,
  message,
  Tag,
} from 'antd'
import { ReloadOutlined, EditOutlined, LikeOutlined, DislikeOutlined } from '@ant-design/icons'
import { avatarMaxStyle, pillTagStyle, brandNavy, brandOrange, accentTint, accentTintBorder, borderGray } from './tagStyles.js'
import AskTag from './AskTag.jsx'
import AskAutomatisorPanel from './AskAutomatisorPanel.jsx'
import SequenceTimeline from './SequenceTimeline.jsx'
import { listProjectPeople } from './api/people.js'
import { getMessagingContent, setMessagingContent as persistMessagingContent } from './api/messaging.js'
import { listCampaignSequence, updateSequenceDays } from './api/sequence.js'
import { patchCampaignForProject } from './api/campaigns.js'
import { formulateMessaging, createAllCampaigns } from './services/openaiGenerate.js'
import { DEPARTMENTS, SENIORITIES } from './constants/campaign.js'
import { EDIT_STEP, STAGE, resolveCampaignPanelState } from './workflow.js'
import { capture } from './lib/analytics.js'
import { CHAT_TOPIC } from './services/askAutomatisorChat.js'

const { TextArea } = Input
const { Text } = Typography

const riskColor = { High: 'red', Medium: 'gold', Low: 'green' }
const confidenceColor = { High: 'green', Medium: 'gold' }

const sectionTitleStyle = { fontSize: 14, fontWeight: 600, color: 'rgba(0, 0, 0, 0.88)' }

const channelOptions = [
  { value: 'email', label: 'Email' },
  {
    value: 'linkedin',
    label: (
      <span>
        LinkedIn <Text style={{ color: brandOrange }}>(Coming Soon)</Text>
      </span>
    ),
    disabled: true,
  },
  {
    value: 'call',
    label: (
      <span>
        Call <Text style={{ color: brandOrange }}>(Coming Soon)</Text>
      </span>
    ),
    disabled: true,
  },
]

const outreachStrategyOptions = [
  { value: 'single', label: 'Single Threaded' },
  {
    value: 'multi',
    label: (
      <span>
        Multi-Threaded <Text style={{ color: brandOrange }}>(Coming Soon)</Text>
      </span>
    ),
    disabled: true,
  },
  {
    value: 'conditional',
    label: (
      <span>
        Conditional <Text style={{ color: brandOrange }}>(Coming Soon)</Text>
      </span>
    ),
    disabled: true,
  },
]

function SignalRow({ item, expanded, onToggle }) {
  return (
    <div style={{ border: `1px solid ${borderGray}`, borderRadius: 8, padding: 12 }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          cursor: 'pointer',
        }}
        onClick={onToggle}
      >
        <Space size={8} align="center">
          <Text style={{ fontSize: 14 }}>{item.signal}</Text>
          <Tag style={{ ...pillTagStyle, fontSize: 10 }}>{item.scope}</Tag>
        </Space>
        <Tag color={riskColor[item.risk]}>{item.risk}</Tag>
      </div>
      {expanded && (
        <div style={{ marginTop: 12 }}>
          <Space orientation="vertical" size={8} style={{ width: '100%' }}>
            <div>
              <Text type="secondary" style={{ fontSize: 12 }}>
                Description
              </Text>
              <div>
                <Text>{item.description}</Text>
              </div>
            </div>
            <div>
              <Text type="secondary" style={{ fontSize: 12 }}>
                Cost of not automating
              </Text>
              <div>
                <Text>{item.costOfNotAutomating}</Text>
              </div>
            </div>
            <div>
              <Text type="secondary" style={{ fontSize: 12 }}>
                Confidence
              </Text>
              <div>
                <Tag color={confidenceColor[item.confidence]}>{item.confidence}</Tag>
              </div>
            </div>
          </Space>
        </div>
      )}
    </div>
  )
}

function MessagingCard({ title, text, signals, onAsk, onSave, disabled }) {
  const [expandedIndex, setExpandedIndex] = useState(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(text || '')
  const [saving, setSaving] = useState(false)
  const canEdit = !signals && typeof onSave === 'function'

  const startEdit = () => {
    if (!canEdit || disabled) return
    setDraft(text || '')
    setEditing(true)
  }

  const cancelEdit = () => {
    setDraft(text || '')
    setEditing(false)
  }

  const saveEdit = async () => {
    const next = draft.trim()
    if (!next) {
      message.warning('Messaging strategy cannot be empty')
      return
    }
    if (next === (text || '').trim()) {
      setEditing(false)
      return
    }
    setSaving(true)
    try {
      await onSave(next)
      setEditing(false)
    } catch (err) {
      console.error('Failed to save messaging strategy', err)
      message.error(err.message || 'Failed to save messaging strategy')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card title={title} size="small">
      {signals ? (
        <Space orientation="vertical" size={8} style={{ width: '100%' }}>
          {signals.map((item, i) => (
            <SignalRow
              key={`${item.signal}-${i}`}
              item={item}
              expanded={expandedIndex === i}
              onToggle={() => setExpandedIndex(expandedIndex === i ? null : i)}
            />
          ))}
        </Space>
      ) : editing ? (
        <TextArea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          autoSize={{ minRows: 4, maxRows: 12 }}
          disabled={saving}
        />
      ) : (
        <div style={{ cursor: canEdit && !disabled ? 'text' : undefined }} onClick={startEdit}>
          <Text>{text}</Text>
        </div>
      )}
      <div style={{ marginTop: 16 }}>
        {editing ? (
          <Space size={8}>
            <Button type="primary" size="small" loading={saving} onClick={saveEdit}>
              Save
            </Button>
            <Button size="small" disabled={saving} onClick={cancelEdit}>
              Cancel
            </Button>
          </Space>
        ) : (
          <Space size={12} style={{ fontSize: 13 }}>
            <Tooltip title="Regenerate">
              <ReloadOutlined />
            </Tooltip>
            {canEdit && (
              <Tooltip title={disabled ? 'Editing is unavailable' : 'Edit'}>
                <EditOutlined
                  style={{ cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.45 : 1 }}
                  onClick={startEdit}
                />
              </Tooltip>
            )}
            <Tooltip title="Helpful">
              <LikeOutlined />
            </Tooltip>
            <Tooltip title="Not helpful">
              <DislikeOutlined />
            </Tooltip>
            <AskTag onClick={onAsk} />
          </Space>
        )}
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
          <Avatar>{person.name.charAt(0)}</Avatar>
        </Tooltip>
      ))}
    </Avatar.Group>
  )
}

function hasCompleteMessaging(content) {
  return DEPARTMENTS.every(
    (d) => content?.[d]?.strategy && Array.isArray(content?.[d]?.relevantSignals) && content[d].relevantSignals.length > 0,
  )
}

/**
 * @param {object} props
 * @param {object} props.record
 * @param {string} [props.projectId] — cohort campaign row (goal/messaging/sequence)
 * @param {(accountId: string, stage: string) => void} [props.onWorkflowChange]
 * @param {string} [props.tableStage]
 * @param {object} [props.panelState] — persisted funnel state from AccountsTable
 * @param {(accountId: string, patch: object) => void} [props.onPanelStateChange]
 */
function EditPanel({ record, projectId, onWorkflowChange, tableStage, panelState, onPanelStateChange }) {
  const resolved = resolveCampaignPanelState(panelState, tableStage)
  const accountId = record.id

  const panelStateChangeRef = useRef(onPanelStateChange)
  const workflowChangeRef = useRef(onWorkflowChange)
  panelStateChangeRef.current = onPanelStateChange
  workflowChangeRef.current = onWorkflowChange

  const [activeTab, setActiveTab] = useState(resolved.activeTab)
  const [editStep, setEditStep] = useState(resolved.editStep)
  const [goal, setGoal] = useState(record.goal ?? '')
  const [goalAtFormulate, setGoalAtFormulate] = useState(resolved.goalAtFormulate)
  const [channel, setChannel] = useState('email')
  const [outreachStrategy, setOutreachStrategy] = useState('single')
  const [pace, setPace] = useState([
    record.sequenceSelection?.min ?? resolved.sequenceSelection?.min ?? 3,
    record.sequenceSelection?.max ?? resolved.sequenceSelection?.max ?? 5,
  ])
  const [riskHighOnly, setRiskHighOnly] = useState(false)
  const [confidenceHighOnly, setConfidenceHighOnly] = useState(false)
  const [departmentFilter, setDepartmentFilter] = useState('All')
  const [campaignDepartment, setCampaignDepartment] = useState(DEPARTMENTS[0])
  const [campaignSeniority, setCampaignSeniority] = useState(SENIORITIES[1])

  const [people, setPeople] = useState([])
  const [messagingContent, setMessagingContent] = useState({})
  const [sequence, setSequence] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [formulating, setFormulating] = useState(resolved.status === 'formulating')
  const [creating, setCreating] = useState(resolved.status === 'creating')
  const [launching, setLaunching] = useState(false)
  const [actionError, setActionError] = useState(null)
  // Messaging Ask drawer: { department, kind: 'signals'|'strategy', signals, strategy }
  const [messagingAsk, setMessagingAsk] = useState(null)

  const persistPanel = (patch) => {
    panelStateChangeRef.current?.(accountId, patch)
  }

  const setTableStage = (stage) => {
    workflowChangeRef.current?.(accountId, stage)
  }

  const setFunnel = (nextStep, nextTab, extra = {}) => {
    setEditStep(nextStep)
    if (nextTab) setActiveTab(nextTab)
    persistPanel({
      editStep: nextStep,
      activeTab: nextTab || nextStep,
      ...extra,
    })
  }

  const messagingReady =
    editStep === EDIT_STEP.MESSAGING || editStep === EDIT_STEP.CAMPAIGN || editStep === EDIT_STEP.LAUNCHED
  const campaignReady = editStep === EDIT_STEP.CAMPAIGN || editStep === EDIT_STEP.LAUNCHED
  const launched = editStep === EDIT_STEP.LAUNCHED

  // Keep local funnel in sync when parent panel state advances (e.g. job finished while drawer closed)
  useEffect(() => {
    const next = resolveCampaignPanelState(panelState, tableStage)
    setEditStep(next.editStep)
    setActiveTab(next.activeTab)
    setGoalAtFormulate(next.goalAtFormulate)
    if (next.sequenceSelection?.min != null && next.sequenceSelection?.max != null) {
      setPace([next.sequenceSelection.min, next.sequenceSelection.max])
    }
    if (next.status === 'formulating') setFormulating(true)
    if (next.status === 'creating') setCreating(true)
    if (next.status === 'ready_messaging' || next.status === 'ready_campaign' || next.status === 'launched' || next.status === 'idle') {
      if (next.status !== 'formulating') setFormulating(false)
      if (next.status !== 'creating') setCreating(false)
    }
  }, [panelState, tableStage])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    Promise.all([listProjectPeople(projectId, accountId), getMessagingContent(projectId)])
      .then(([fetchedPeople, fetchedMessaging]) => {
        if (cancelled) return
        const messaging = fetchedMessaging && typeof fetchedMessaging === 'object' ? fetchedMessaging : {}
        setPeople(Array.isArray(fetchedPeople) ? fetchedPeople : [])
        setMessagingContent(messaging)
        setError(null)
      })
      .catch((err) => {
        if (!cancelled) setError(err.message)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- hydrate once per account/cohort open
  }, [accountId, projectId])

  // Keep Campaign selectors on a pair that actually has recipients
  useEffect(() => {
    const targeted = people.filter((p) => p.isTarget)
    const depts = DEPARTMENTS.filter((d) => targeted.some((p) => p.department === d))
    if (depts.length === 0) return

    const dept = depts.includes(campaignDepartment) ? campaignDepartment : depts[0]
    const seniorities = SENIORITIES.filter((s) =>
      targeted.some((p) => p.department === dept && p.seniority === s),
    )
    if (seniorities.length === 0) return

    const seniority = seniorities.includes(campaignSeniority) ? campaignSeniority : seniorities[0]
    if (dept !== campaignDepartment) setCampaignDepartment(dept)
    if (seniority !== campaignSeniority) setCampaignSeniority(seniority)
  }, [people, campaignDepartment, campaignSeniority])

  useEffect(() => {
    if (!campaignReady) return
    let cancelled = false
    listCampaignSequence(projectId, { department: campaignDepartment, seniority: campaignSeniority })
      .then((fetchedSequence) => {
        if (!cancelled) setSequence(Array.isArray(fetchedSequence) ? fetchedSequence : [])
      })
      .catch((err) => console.error('Failed to load campaign sequence', err))
    return () => {
      cancelled = true
    }
  }, [projectId, campaignDepartment, campaignSeniority, campaignReady])

  const handleWaitChange = async (key, days) => {
    setSequence((prev) => prev.map((node) => (node.key === key ? { ...node, days } : node)))
    try {
      await updateSequenceDays(projectId, key, days, {
        department: campaignDepartment,
        seniority: campaignSeniority,
      })
    } catch (err) {
      console.error('Failed to update sequence days', err)
    }
  }

  const handleGoalChange = (value) => {
    setGoal(value)
    setActionError(null)
    if (goalAtFormulate != null && value.trim() !== goalAtFormulate) {
      setGoalAtFormulate(null)
      setFunnel(EDIT_STEP.GOALS, 'goals', { goalAtFormulate: null, status: 'idle' })
    }
  }

  const handleGoalBlur = async () => {
    try {
      await patchCampaignForProject(projectId, { goal })
    } catch (err) {
      console.error('Failed to save goal', err)
    }
  }

  const handleSaveStrategy = async (department, strategy) => {
    const next = {
      ...messagingContent,
      [department]: {
        ...(messagingContent[department] || {}),
        strategy,
      },
    }
    await persistMessagingContent(projectId, next)
    setMessagingContent(next)
  }

  const handleFormulate = async () => {
    const trimmed = goal.trim()
    if (!trimmed) {
      setActionError('Add a campaign goal before formulating messaging')
      return
    }
    setActionError(null)
    setFormulating(true)
    // Persist immediately so close/reopen does not reset the funnel
    setGoalAtFormulate(trimmed)
    persistPanel({
      editStep: EDIT_STEP.GOALS,
      activeTab: 'goals',
      goalAtFormulate: trimmed,
      status: 'formulating',
    })
    setTableStage(STAGE.CREATING_CAMPAIGN)
    try {
      await patchCampaignForProject(projectId, { goal: trimmed })
      const messaging = await formulateMessaging(accountId, { projectId })
      setMessagingContent(messaging)
      setGoalAtFormulate(trimmed)
      setFunnel(EDIT_STEP.MESSAGING, 'messaging', { goalAtFormulate: trimmed, status: 'ready_messaging' })
      setTableStage(STAGE.PEOPLE_READY)
      capture('campaign messaging formulated', { project_id: projectId, account_id: accountId })
      message.success('Messaging formulated for all departments')
    } catch (err) {
      setActionError(err.message)
      persistPanel({ status: 'idle', editStep: EDIT_STEP.GOALS, activeTab: 'goals', goalAtFormulate: trimmed })
      setTableStage(STAGE.PEOPLE_READY)
    } finally {
      setFormulating(false)
    }
  }

  const handleCreateCampaigns = async () => {
    if (!messagingReady || !hasCompleteMessaging(messagingContent)) {
      setActionError('Formulate messaging before creating campaigns')
      return
    }
    if (goalAtFormulate != null && goal.trim() !== goalAtFormulate) {
      setActionError('Goal changed — formulate messaging again before creating campaigns')
      return
    }
    setActionError(null)
    setCreating(true)
    persistPanel({
      editStep: EDIT_STEP.MESSAGING,
      activeTab: 'messaging',
      goalAtFormulate,
      sequenceSelection: { min: pace[0], max: pace[1] },
      status: 'creating',
    })
    setTableStage(STAGE.CREATING_CAMPAIGN)
    try {
      const sequenceSelection = { min: pace[0], max: pace[1] }
      await patchCampaignForProject(projectId, { sequence_selection: sequenceSelection })
      await createAllCampaigns(accountId, { sequenceSelection, projectId })
      setFunnel(EDIT_STEP.CAMPAIGN, 'campaign', {
        goalAtFormulate,
        sequenceSelection,
        status: 'ready_campaign',
      })
      setTableStage(STAGE.LAUNCH_CAMPAIGN)
      capture('campaign sequences created', { project_id: projectId, account_id: accountId })
      message.success('Campaigns created for all departments and seniorities')
    } catch (err) {
      setActionError(err.message)
      persistPanel({
        editStep: EDIT_STEP.MESSAGING,
        activeTab: 'messaging',
        goalAtFormulate,
        status: 'ready_messaging',
      })
      setTableStage(STAGE.PEOPLE_READY)
    } finally {
      setCreating(false)
    }
  }

  const handleLaunch = async () => {
    if (!campaignReady) return
    setLaunching(true)
    setActionError(null)
    try {
      setFunnel(EDIT_STEP.LAUNCHED, 'campaign', { goalAtFormulate, status: 'launched' })
      setTableStage(STAGE.CAMPAIGN_IN_PROGRESS)
      capture('campaign launched', { project_id: projectId, account_id: accountId })
      message.success('Campaign launched')
    } catch (err) {
      setActionError(err.message)
    } finally {
      setLaunching(false)
    }
  }

  const handleTabChange = (key) => {
    if (key === 'messaging' && !messagingReady) return
    if (key === 'campaign' && !campaignReady) return
    setActiveTab(key)
    persistPanel({ activeTab: key })
  }

  const departments = departmentFilter === 'All' ? DEPARTMENTS : [departmentFilter]
  const targetedPeople = people.filter((p) => p.isTarget)

  // Campaign UI: only show dept/seniority pairs that have targeted recipients.
  // Sequences are still generated for all DEPARTMENTS × SENIORITIES.
  const campaignDepartmentsWithRecipients = DEPARTMENTS.filter((d) =>
    targetedPeople.some((p) => p.department === d),
  )
  const campaignSenioritiesWithRecipients = SENIORITIES.filter((s) =>
    targetedPeople.some((p) => p.department === campaignDepartment && p.seniority === s),
  )
  const campaignRecipients = targetedPeople.filter(
    (p) => p.department === campaignDepartment && p.seniority === campaignSeniority,
  )
  const emailCount = sequence.filter((n) => n.type === 'email').length
  const totalDays = sequence.filter((n) => n.type === 'wait').reduce((sum, n) => sum + (n.days ?? 0), 0)

  if (loading) return <Spin />
  if (error) return <Alert type="error" title={error} />

  const items = [
    {
      key: 'goals',
      label: 'Goals',
      children: (
        <Space orientation="vertical" size={16} style={{ width: '100%' }}>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <Button
              className="force-primary-btn"
              type="primary"
              loading={formulating}
              disabled={!goal.trim() || formulating || creating}
              onClick={handleFormulate}
            >
              {formulating ? 'Formulating' : 'Formulate Messaging'}
            </Button>
          </div>
          <Card style={{ background: accentTint, border: `1px solid ${accentTintBorder}` }}>
            <div>
              <Text style={{ display: 'block', marginBottom: 8, ...sectionTitleStyle }}>Campaign Goal</Text>
              <TextArea
                value={goal}
                onChange={(e) => handleGoalChange(e.target.value)}
                onBlur={handleGoalBlur}
                placeholder="Describe the goal for this campaign"
                autoSize={{ minRows: 10, maxRows: 16 }}
                disabled={formulating || creating}
              />
            </div>
            <div style={{ marginTop: 24 }}>
              <Text style={{ display: 'block', marginBottom: 8, ...sectionTitleStyle }}>Channel</Text>
              <Select value={channel} onChange={setChannel} style={{ width: 280 }} options={channelOptions} />
            </div>
            <div style={{ marginTop: 24 }}>
              <Text style={{ display: 'block', marginBottom: 8, ...sectionTitleStyle }}>Outreach Strategy</Text>
              <Select
                value={outreachStrategy}
                onChange={setOutreachStrategy}
                style={{ width: 280 }}
                options={outreachStrategyOptions}
              />
            </div>
            <div style={{ marginTop: 24 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <Text style={sectionTitleStyle}>Number of touch points</Text>
                <Text type="secondary">
                  ({pace[0]} - {pace[1]})
                </Text>
              </div>
              <Slider
                range
                min={3}
                max={10}
                step={1}
                value={pace}
                disabled={formulating || creating || launched}
                onChange={(value) => {
                  setPace(value)
                  const sequenceSelection = { min: value[0], max: value[1] }
                  persistPanel({ sequenceSelection })
                  patchCampaignForProject(projectId, { sequence_selection: sequenceSelection }).catch((err) =>
                    console.error('Failed to save sequence selection', err),
                  )
                }}
                style={{ maxWidth: 420 }}
              />
            </div>
            <div style={{ marginTop: 24 }}>
              <Text style={{ display: 'block', marginBottom: 8, ...sectionTitleStyle }}>
                Signal selection preferences
              </Text>
              <Space size={24}>
                <Space size={8} align="center">
                  <Text>Risks</Text>
                  <Switch
                    checkedChildren="High"
                    unCheckedChildren="All"
                    checked={riskHighOnly}
                    onChange={setRiskHighOnly}
                  />
                </Space>
                <Space size={8} align="center">
                  <Text>Confidence</Text>
                  <Switch
                    checkedChildren="High"
                    unCheckedChildren="All"
                    checked={confidenceHighOnly}
                    onChange={setConfidenceHighOnly}
                  />
                </Space>
              </Space>
            </div>
          </Card>
        </Space>
      ),
    },
    {
      key: 'messaging',
      label: 'Messaging',
      disabled: !messagingReady,
      children: (
        <Space orientation="vertical" size={24} style={{ width: '100%' }}>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <Button
              className="force-primary-btn"
              type="primary"
              loading={creating}
              disabled={!messagingReady || creating || formulating || launched}
              onClick={handleCreateCampaigns}
            >
              {creating ? 'Creating' : 'Create Campaign'}
            </Button>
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
            if (!content?.strategy) return null
            const signals = Array.isArray(content.relevantSignals) ? content.relevantSignals : []
            return (
              <Card
                key={department}
                title={<Text style={{ color: brandNavy, fontSize: 18 }}>{department}</Text>}
                extra={<DepartmentAvatars people={people.filter((p) => p.department === department)} />}
                style={{ background: '#F5F6FA', border: `1px solid ${accentTintBorder}` }}
              >
                <Space orientation="vertical" size={16} style={{ width: '100%' }}>
                  <MessagingCard
                    title="Relevant Signals"
                    signals={signals}
                    onAsk={() =>
                      setMessagingAsk({
                        department,
                        kind: 'signals',
                        signals,
                        strategy: content.strategy,
                      })
                    }
                  />
                  <MessagingCard
                    title="Messaging Strategy"
                    text={content.strategy}
                    disabled={launched || formulating || creating}
                    onSave={(strategy) => handleSaveStrategy(department, strategy)}
                    onAsk={() =>
                      setMessagingAsk({
                        department,
                        kind: 'strategy',
                        signals,
                        strategy: content.strategy,
                      })
                    }
                  />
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
      disabled: !campaignReady,
      children: (
        <Space orientation="vertical" size={24} style={{ width: '100%' }}>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <Button type="primary" loading={launching} disabled={launched || !campaignReady} onClick={handleLaunch}>
              {launched ? 'Launched' : 'Launch Campaign'}
            </Button>
          </div>

          {campaignDepartmentsWithRecipients.length === 0 ? (
            <Alert
              type="info"
              showIcon
              title="No campaign recipients yet"
              description="Target people in Fulfillment, Distribution, or C-Suite to view campaigns for those segments."
            />
          ) : (
            <>
              <Space size="middle">
                <Space size={8}>
                  <Text strong>Department</Text>
                  <Select
                    value={campaignDepartment}
                    onChange={(dept) => {
                      setCampaignDepartment(dept)
                      const nextSeniorities = SENIORITIES.filter((s) =>
                        targetedPeople.some((p) => p.department === dept && p.seniority === s),
                      )
                      if (nextSeniorities.length && !nextSeniorities.includes(campaignSeniority)) {
                        setCampaignSeniority(nextSeniorities[0])
                      }
                    }}
                    style={{ minWidth: 180 }}
                    options={campaignDepartmentsWithRecipients.map((d) => ({ value: d, label: d }))}
                  />
                </Space>
                <Space size={8}>
                  <Text strong>Seniority</Text>
                  <Select
                    value={campaignSeniority}
                    onChange={setCampaignSeniority}
                    style={{ minWidth: 200 }}
                    options={campaignSenioritiesWithRecipients.map((s) => ({ value: s, label: s }))}
                  />
                </Space>
              </Space>

              <Card title="Summary">
                <div style={{ border: `1px solid ${accentTintBorder}`, borderRadius: 8 }}>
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
                <SequenceTimeline sequence={sequence} onWaitDaysChange={handleWaitChange} />
              </Card>
            </>
          )}
        </Space>
      ),
    },
  ]

  const messagingAskKey = messagingAsk
    ? `${messagingAsk.department}:${messagingAsk.kind}`
    : null
  const messagingAskMeta = messagingAsk
    ? messagingAsk.kind === 'signals'
      ? {
          signal: `${messagingAsk.department} relevant signals`,
          description: (messagingAsk.signals || [])
            .map((s) => s.signal)
            .filter(Boolean)
            .join('; '),
        }
      : {
          signal: `${messagingAsk.department} messaging strategy`,
          description: messagingAsk.strategy || '',
        }
    : undefined
  const messagingAskQuestion =
    messagingAsk?.kind === 'signals'
      ? `explain why these relevant signals were chosen for ${messagingAsk.department}`
      : messagingAsk?.kind === 'strategy'
        ? `explain why this messaging strategy was recommended for ${messagingAsk.department}`
        : undefined

  return (
    <Space orientation="vertical" size={12} style={{ width: '100%' }}>
      {actionError && <Alert type="error" showIcon title={actionError} />}
      <Tabs activeKey={activeTab} onChange={handleTabChange} items={items} />
      <AskAutomatisorPanel
        key={messagingAskKey}
        open={!!messagingAsk}
        onClose={() => setMessagingAsk(null)}
        accountId={accountId}
        contextScope="messaging"
        topic={
          messagingAsk?.kind === 'strategy'
            ? CHAT_TOPIC.MESSAGING_STRATEGY
            : CHAT_TOPIC.MESSAGING_SIGNALS
        }
        signalMeta={messagingAskMeta}
        initialQuestion={messagingAskQuestion}
        header={
          messagingAsk && (
            <Text strong>
              {messagingAsk.department} —{' '}
              {messagingAsk.kind === 'signals' ? 'Relevant Signals' : 'Messaging Strategy'}
            </Text>
          )
        }
      />
    </Space>
  )
}

export default EditPanel

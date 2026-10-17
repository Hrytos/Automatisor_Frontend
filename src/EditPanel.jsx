import { useCallback, useEffect, useRef, useState } from 'react'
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
  Table,
} from 'antd'
import {
  EditOutlined,
  LikeOutlined,
  DislikeOutlined,
  ExclamationCircleOutlined,
} from '@ant-design/icons'
import { avatarMaxStyle, pillTagStyle, brandNavy, brandOrange, accentTint, accentTintBorder, borderGray } from './tagStyles.js'
import AskTag from './AskTag.jsx'
import AskAutomatisorPanel from './AskAutomatisorPanel.jsx'
import SequenceTimeline from './SequenceTimeline.jsx'
import { listPeople, listPeopleForCohort } from './api/people.js'
import PeoplePanel from './PeoplePanel.jsx'
import CampaignPeopleScopeFields from './components/CampaignPeopleScopeFields.jsx'
import PlanUpgradeTag from './components/PlanUpgradeTag.jsx'
import { setMessagingContent as persistMessagingContent } from './api/messaging.js'
import {
  listCampaignSequence,
  pickCampaignSequenceFromBundle,
  updateSequenceDays,
  updateSequenceEmail,
} from './api/sequence.js'
import { ensureCampaignForProjectAccount, patchCampaignForProjectAccount } from './api/campaigns.js'
import {
  ACCOUNT_MESSAGING_KEY,
  DEPARTMENTS,
  SENIORITIES,
  isAccountLevelMessagingContent,
  normalizePersonalisationSettings,
  derivePersonalisationLevel,
  PERSONALISATION_LEVELS,
  personalisationLevelAllowed,
  emptyPersonalisationScopeFields,
  resolveMessagingDepartmentBlock,
} from './constants/campaign.js'
import { getTeamPlanContext } from './plans/index.js'
import { hasCampaignDepartmentPicker, hasCampaignLaunch } from './features/prospect/planCampaign.js'
import { PLAN_UPGRADE_TOOLTIP } from './plans/planUpgrade.js'
import { EDIT_STEP } from './workflow.js'
import {
  campaignHasGeneratedSequences,
  hasCampaignSequenceBundle,
  hasCompleteMessaging,
  isMessagingStale,
  isPeopleStepCompleted,
  isSequenceBuildCurrent,
  campaignBuilderSyncRevision,
  resolveCampaignPanelFromCampaign,
} from './lib/campaignBuilderState.js'
import {
  patchCampaignBuilderFunnel,
  patchCampaignBuilderTab,
  saveCampaignPreferences,
  startCreateCampaigns,
  startFormulateMessaging,
  startLaunchCampaign,
} from './services/campaignBuilder.js'
import { useCampaignBuilder } from './lib/useCampaignBuilder.js'
import { capture } from './lib/analytics.js'
import { CHAT_TOPIC } from './services/askAutomatisorChat.js'

const { TextArea } = Input
const { Text } = Typography

const riskColor = { High: 'red', Medium: 'gold', Low: 'green' }
const confidenceColor = { High: 'green', Medium: 'gold' }

const sectionTitleStyle = { fontSize: 14, fontWeight: 600, color: 'rgba(0, 0, 0, 0.88)' }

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
  const maxVisible = 3
  const shown = people.slice(0, maxVisible)
  const overflow = people.length - shown.length
  return (
    <Avatar.Group>
      {shown.map((person) => (
        <Tooltip key={person.key} title={person.name}>
          <Avatar>{person.name.charAt(0)}</Avatar>
        </Tooltip>
      ))}
      {overflow > 0 ? <Avatar style={avatarMaxStyle}>+{overflow}</Avatar> : null}
    </Avatar.Group>
  )
}

function collectPreferences(
  channel,
  outreachStrategy,
  riskHighOnly,
  confidenceHighOnly,
  personalisationSettings,
) {
  return {
    channel,
    outreachStrategy,
    riskHighOnly,
    confidenceHighOnly,
    personalisationSettings,
    personalisationLevel: derivePersonalisationLevel(personalisationSettings),
  }
}

const goalsSelectWidth = 280

/**
 * @param {object} props
 * @param {object} props.record
 * @param {string} [props.projectId] — cohort campaign row (goal/messaging/sequence)
 * @param {object} [props.campaign] — initial cohort campaign row
 * @param {(campaign: object) => void} [props.onCampaignChange]
 */
function EditPanel({ record, projectId, campaign: campaignProp, onCampaignChange }) {
  const accountId = record.id
  const liveCampaign = useCampaignBuilder(projectId, accountId)
  const campaign = liveCampaign || campaignProp
  const resolved = resolveCampaignPanelFromCampaign(campaign)

  const onCampaignChangeRef = useRef(onCampaignChange)
  onCampaignChangeRef.current = onCampaignChange
  const campaignRowKeyRef = useRef(null)
  const campaignSyncRevisionRef = useRef('')
  const goalDirtyRef = useRef(false)

  const [activeTab, setActiveTab] = useState(resolved.activeTab)
  const [editStep, setEditStep] = useState(resolved.editStep)
  const [goal, setGoal] = useState(campaign?.goal ?? record.goal ?? '')
  const [goalAtFormulate, setGoalAtFormulate] = useState(resolved.goalAtFormulate)
  const [channel, setChannel] = useState(resolved.preferences.channel)
  const [outreachStrategy, setOutreachStrategy] = useState(resolved.preferences.outreachStrategy)
  const [pace, setPace] = useState([
    campaign?.sequenceSelection?.min ?? resolved.sequenceSelection?.min ?? 3,
    campaign?.sequenceSelection?.max ?? resolved.sequenceSelection?.max ?? 5,
  ])
  const [riskHighOnly, setRiskHighOnly] = useState(resolved.preferences.riskHighOnly)
  const [confidenceHighOnly, setConfidenceHighOnly] = useState(resolved.preferences.confidenceHighOnly)
  const [personalisationSettings, setPersonalisationSettings] = useState(() =>
    normalizePersonalisationSettings(
      resolved.preferences.personalisationSettings,
      resolved.preferences.personalisationLevel,
      accountId,
    ),
  )
  const [planAllowsPersonalisationPicker, setPlanAllowsPersonalisationPicker] = useState(false)
  const [planAllowsLaunch, setPlanAllowsLaunch] = useState(false)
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
  const [actionError, setActionError] = useState(resolved.error)
  // Messaging Ask drawer: { department, kind: 'signals'|'strategy', signals, strategy }
  const [messagingAsk, setMessagingAsk] = useState(null)
  const [addPeopleOpen, setAddPeopleOpen] = useState(false)

  const goalHasText = Boolean(goal.trim())
  const peopleTabReady = goalHasText
  const peopleStepCompleted = isPeopleStepCompleted(campaign, messagingContent)
  const messagingFormulated = hasCompleteMessaging(messagingContent)
  const messagingStale = isMessagingStale(campaign, messagingContent, goal.trim())
  const sequencesUpToDate =
    !messagingStale &&
    isSequenceBuildCurrent(campaign, {
      messagingContent,
      goalText: goal.trim(),
    })
  const messagingTabReady =
    peopleStepCompleted ||
    messagingFormulated ||
    editStep === EDIT_STEP.MESSAGING ||
    editStep === EDIT_STEP.CAMPAIGN ||
    editStep === EDIT_STEP.LAUNCHED
  const campaignReady = editStep === EDIT_STEP.CAMPAIGN || editStep === EDIT_STEP.LAUNCHED
  const campaignTabAccessible = campaignReady || campaignHasGeneratedSequences(campaign)
  const launched = editStep === EDIT_STEP.LAUNCHED
  const targetedPeopleCount = people.filter((p) => p.isTarget).length

  // Load goal from DB only when switching campaign rows — not on every poll/snapshot refresh.
  useEffect(() => {
    const rowKey = campaign?.campaignId ? String(campaign.campaignId) : `draft:${projectId}:${accountId}`
    if (campaignRowKeyRef.current === rowKey) return
    campaignRowKeyRef.current = rowKey
    campaignSyncRevisionRef.current = ''
    if (!goalDirtyRef.current) {
      setGoal(campaign?.goal ?? record.goal ?? '')
    }
    setGoalAtFormulate(resolveCampaignPanelFromCampaign(campaign).goalAtFormulate)
  }, [campaign, projectId, accountId, record.goal])

  useEffect(() => {
    if (!campaign) return
    const revision = campaignBuilderSyncRevision(campaign)
    if (campaignSyncRevisionRef.current === revision) return
    campaignSyncRevisionRef.current = revision
    const next = resolveCampaignPanelFromCampaign(campaign)
    setEditStep(next.editStep)
    setActiveTab(next.activeTab)
    setMessagingContent(
      campaign.messagingContent && typeof campaign.messagingContent === 'object' ? campaign.messagingContent : {},
    )
    setFormulating(next.status === 'formulating')
    setCreating(next.status === 'creating')
    setActionError(next.error || null)
    if (next.sequenceSelection?.min != null && next.sequenceSelection?.max != null) {
      setPace([next.sequenceSelection.min, next.sequenceSelection.max])
    }
    setChannel(next.preferences.channel)
    setOutreachStrategy(next.preferences.outreachStrategy)
    setRiskHighOnly(next.preferences.riskHighOnly)
    setConfidenceHighOnly(next.preferences.confidenceHighOnly)
    setPersonalisationSettings(
      normalizePersonalisationSettings(
        next.preferences.personalisationSettings,
        next.preferences.personalisationLevel,
        accountId,
      ),
    )
    if (next.goalAtFormulate != null) setGoalAtFormulate(next.goalAtFormulate)
  }, [campaign])

  useEffect(() => {
    let cancelled = false
    getTeamPlanContext()
      .then((plan) => {
        if (cancelled) return
        setPlanAllowsPersonalisationPicker(hasCampaignDepartmentPicker(plan))
        setPlanAllowsLaunch(hasCampaignLaunch(plan))
      })
      .catch(() => {
        if (!cancelled) {
          setPlanAllowsPersonalisationPicker(false)
          setPlanAllowsLaunch(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!projectId || !accountId) return
    ensureCampaignForProjectAccount(projectId, accountId)
      .then((created) => {
        const rowKey = created?.campaignId ? String(created.campaignId) : null
        if (rowKey && campaignRowKeyRef.current !== rowKey) {
          campaignRowKeyRef.current = rowKey
          if (!goalDirtyRef.current) {
            setGoal(created.goal ?? '')
          }
          setGoalAtFormulate(resolveCampaignPanelFromCampaign(created).goalAtFormulate)
        }
        onCampaignChangeRef.current?.(created)
      })
      .catch((err) => console.error('Failed to ensure account campaign', err))
  }, [projectId, accountId])

  const reloadPeople = useCallback(async () => {
    if (!accountId) return
    const loadPeople = projectId
      ? () => listPeopleForCohort(projectId, accountId)
      : () => listPeople(accountId)
    const fetchedPeople = await loadPeople()
    setPeople(Array.isArray(fetchedPeople) ? fetchedPeople : [])
    setError(null)
  }, [accountId, projectId])

  useEffect(() => {
    if (!accountId) return undefined
    let cancelled = false
    setLoading(true)
    reloadPeople()
      .catch((err) => {
        if (!cancelled) setError(err.message)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [accountId, projectId, reloadPeople])

  const lockCampaignScopeFilters = !planAllowsPersonalisationPicker

  // Keep Campaign selectors on a pair that actually has recipients (multi-segment plans only).
  useEffect(() => {
    if (lockCampaignScopeFilters) return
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
  }, [people, campaignDepartment, campaignSeniority, lockCampaignScopeFilters])

  const sequenceDepartment = lockCampaignScopeFilters ? ACCOUNT_MESSAGING_KEY : campaignDepartment
  const sequenceSeniority = lockCampaignScopeFilters ? ACCOUNT_MESSAGING_KEY : campaignSeniority

  useEffect(() => {
    if (!projectId || !accountId) return undefined
    const wantSequence = campaignReady || activeTab === 'campaign'
    if (!wantSequence) return undefined
    if (activeTab === 'campaign' && !campaignTabAccessible) return undefined

    if (hasCampaignSequenceBundle(campaign?.campaignSequence)) {
      const local = pickCampaignSequenceFromBundle(campaign.campaignSequence, {
        department: sequenceDepartment,
        seniority: sequenceSeniority,
      })
      if (Array.isArray(local) && local.length) setSequence(local)
    }

    let cancelled = false
    listCampaignSequence(projectId, accountId, {
      department: sequenceDepartment,
      seniority: sequenceSeniority,
    })
      .then((fetchedSequence) => {
        if (!cancelled) setSequence(Array.isArray(fetchedSequence) ? fetchedSequence : [])
      })
      .catch((err) => console.error('Failed to load campaign sequence', err))
    return () => {
      cancelled = true
    }
  }, [
    projectId,
    accountId,
    activeTab,
    campaignReady,
    campaignTabAccessible,
    sequenceDepartment,
    sequenceSeniority,
    campaign?.campaignSequence,
  ])

  const handleWaitChange = async (key, days) => {
    setSequence((prev) => prev.map((node) => (node.key === key ? { ...node, days } : node)))
    try {
      await updateSequenceDays(projectId, accountId, key, days, {
        department: sequenceDepartment,
        seniority: sequenceSeniority,
      })
    } catch (err) {
      console.error('Failed to update sequence days', err)
    }
  }

  const handleEmailChange = async (key, { subject, body }) => {
    await updateSequenceEmail(projectId, accountId, key, { subject, body }, {
      department: sequenceDepartment,
      seniority: sequenceSeniority,
    })
    setSequence((prev) =>
      prev.map((node) => (node.key === key ? { ...node, subject, body } : node)),
    )
  }

  const handleGoalChange = (value) => {
    goalDirtyRef.current = true
    setGoal(value)
    setActionError(null)
  }

  const handleGoalBlur = async () => {
    const trimmed = goal.trim()
    if (!trimmed) {
      goalDirtyRef.current = false
      return
    }
    try {
      const updated = await patchCampaignForProjectAccount(
        projectId,
        accountId,
        { goal: trimmed, metadata: { builder: { contextAccountId: accountId } } },
        { knownCampaign: campaign },
      )
      goalDirtyRef.current = false
      onCampaignChangeRef.current?.(updated)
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
    await persistMessagingContent(projectId, accountId, next)
    setMessagingContent(next)
  }

  const handleContinueToPeople = async () => {
    const trimmed = goal.trim()
    if (!trimmed) {
      setActionError('Add a campaign goal before continuing')
      return
    }
    setActionError(null)
    try {
      await handleGoalBlur()
      await patchCampaignBuilderFunnel(projectId, accountId, { activeTab: 'people' })
      setActiveTab('people')
    } catch (err) {
      setActionError(err.message || 'Failed to save goal')
    }
  }

  const runFormulateMessaging = async ({ successMessage } = {}) => {
    const trimmed = goal.trim()
    if (!trimmed) {
      throw new Error('Add a campaign goal before formulating messaging')
    }
    const preferences = collectPreferences(
      channel,
      outreachStrategy,
      riskHighOnly,
      confidenceHighOnly,
      personalisationSettings,
    )
    setFormulating(true)
    try {
      const updated = await startFormulateMessaging(projectId, accountId, { goal: trimmed, preferences })
      const nextMessaging =
        updated?.messagingContent && typeof updated.messagingContent === 'object'
          ? updated.messagingContent
          : null
      if (nextMessaging && Object.keys(nextMessaging).length) {
        campaignSyncRevisionRef.current = campaignBuilderSyncRevision(updated)
        setMessagingContent(nextMessaging)
      }
      capture('campaign messaging formulated', { project_id: projectId, account_id: accountId })
      message.success(
        successMessage ||
          (planAllowsPersonalisationPicker
            ? 'Messaging formulated for all departments'
            : 'Account messaging formulated'),
      )
    } finally {
      setFormulating(false)
    }
  }

  const handleContinueToMessaging = async () => {
    if (targetedPeopleCount < 1) {
      setActionError('Select at least one person as Target before continuing')
      return
    }
    if (!goal.trim()) {
      setActionError('Add a campaign goal before continuing')
      return
    }
    setActionError(null)
    try {
      await handleGoalBlur()
      const needsFormulation =
        !messagingFormulated || isMessagingStale(campaign, messagingContent, goal.trim())
      await patchCampaignBuilderFunnel(projectId, accountId, { peopleStepCompleted: true })

      if (needsFormulation) {
        await runFormulateMessaging({
          successMessage: messagingFormulated
            ? 'Messaging regenerated for your updated goal'
            : undefined,
        })
      }

      await patchCampaignBuilderFunnel(projectId, accountId, { activeTab: 'messaging' })
      setEditStep(EDIT_STEP.MESSAGING)
      setActiveTab('messaging')
    } catch (err) {
      setActionError(err.message || 'Failed to continue to messaging')
    }
  }

  const handleFormulate = () => {
    if (!peopleStepCompleted) {
      setActionError('Complete the People step before formulating messaging')
      return
    }
    setActionError(null)
    runFormulateMessaging().catch((err) => {
      setActionError(err.message)
    })
  }

  const handleCreateCampaigns = () => {
    if (!messagingFormulated) {
      setActionError('Formulate messaging before creating campaigns')
      return
    }
    if (messagingStale) {
      setActionError('Goal changed — regenerate messaging before creating campaigns')
      return
    }
    setActionError(null)
    setCreating(true)
    const sequenceSelection = { min: pace[0], max: pace[1] }
    const preferences = collectPreferences(
      channel,
      outreachStrategy,
      riskHighOnly,
      confidenceHighOnly,
      personalisationSettings,
    )
    startCreateCampaigns(projectId, accountId, {
      sequenceSelection,
      preferences,
      messagingContent,
    })
      .then((result) => {
        if (result?.skipped) {
          setEditStep(EDIT_STEP.CAMPAIGN)
          setActiveTab('campaign')
          patchCampaignBuilderTab(projectId, accountId, 'campaign').catch(() => {})
          message.info('Campaign already matches your messaging — opened Campaign tab.')
          return
        }
        capture('campaign sequences created', { project_id: projectId, account_id: accountId })
        message.success(
          lockCampaignScopeFilters
            ? 'Campaign created for this account'
            : 'Campaigns created for all departments and seniorities',
        )
      })
      .catch((err) => {
        setActionError(err.message)
      })
      .finally(() => {
        setCreating(false)
      })
  }

  const handleLaunch = async () => {
    if (!campaignReady) return
    setLaunching(true)
    setActionError(null)
    try {
      await startLaunchCampaign(projectId, accountId)
      capture('campaign launched', { project_id: projectId, account_id: accountId })
      message.success('Campaign launched')
    } catch (err) {
      setActionError(err.message)
    } finally {
      setLaunching(false)
    }
  }

  const handleTabChange = (key) => {
    if (key === 'people' && !peopleTabReady) return
    if (key === 'messaging' && !messagingTabReady) return
    if (key === 'campaign' && !campaignTabAccessible) return
    setActiveTab(key)
    patchCampaignBuilderTab(projectId, accountId, key).catch((err) =>
      console.error('Failed to save campaign tab', err),
    )
  }

  const persistPreferences = (nextPrefs, sequenceSelection) => {
    saveCampaignPreferences(projectId, accountId, nextPrefs, { sequenceSelection }).catch((err) =>
      console.error('Failed to save campaign preferences', err),
    )
  }

  useEffect(() => {
    if (planAllowsPersonalisationPicker) return
    setPersonalisationSettings((prev) => {
      if (prev.level === 'Account' && !prev.departments?.length && !prev.seniorities?.length) {
        return prev
      }
      return { ...prev, level: 'Account', ...emptyPersonalisationScopeFields() }
    })
  }, [planAllowsPersonalisationPicker])

  const updatePersonalisationSettings = (patch) => {
    setPersonalisationSettings((prev) => {
      const next = { ...prev, ...patch }
      persistPreferences(
        collectPreferences(channel, outreachStrategy, riskHighOnly, confidenceHighOnly, next),
      )
      return next
    })
  }

  const activePersonalisationLevel =
    personalisationSettings.level || derivePersonalisationLevel(personalisationSettings)

  const handlePersonalisationLevelChange = (level) => {
    updatePersonalisationSettings({
      level,
      accountIds: [accountId],
      ...emptyPersonalisationScopeFields(),
    })
  }

  const hasLegacyDepartmentMessaging = DEPARTMENTS.some((d) =>
    String(messagingContent[d]?.strategy || '').trim(),
  )
  const useAccountLevelMessagingUi =
    isAccountLevelMessagingContent(messagingContent) ||
    (!planAllowsPersonalisationPicker && !hasLegacyDepartmentMessaging)
  const departments = departmentFilter === 'All' ? DEPARTMENTS : [departmentFilter]
  const targetedPeople = people.filter((p) => p.isTarget)

  const campaignDepartmentsWithRecipients = DEPARTMENTS.filter((d) =>
    targetedPeople.some((p) => p.department === d),
  )
  const campaignSenioritiesWithRecipients = SENIORITIES.filter((s) =>
    targetedPeople.some((p) => p.department === campaignDepartment && p.seniority === s),
  )
  const campaignRecipients = lockCampaignScopeFilters
    ? targetedPeople
    : targetedPeople.filter(
        (p) => p.department === campaignDepartment && p.seniority === campaignSeniority,
      )
  const showCampaignContent = lockCampaignScopeFilters
    ? targetedPeople.length > 0
    : campaignDepartmentsWithRecipients.length > 0
  const campaignStrategyBlock = lockCampaignScopeFilters
    ? resolveMessagingDepartmentBlock(messagingContent, ACCOUNT_MESSAGING_KEY)
    : resolveMessagingDepartmentBlock(messagingContent, campaignDepartment)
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
              disabled={!goal.trim() || formulating || creating}
              onClick={handleContinueToPeople}
            >
              Continue to People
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
              <Select
                value={channel}
                optionLabelProp="label"
                popupClassName="plan-upgrade-select-dropdown"
                onChange={(value) => {
                  setChannel(value)
                  persistPreferences(
                    collectPreferences(
                      value,
                      outreachStrategy,
                      riskHighOnly,
                      confidenceHighOnly,
                      personalisationSettings,
                    ),
                  )
                }}
                style={{ width: 280 }}
              >
                <Select.Option value="email" label="Email">
                  Email
                </Select.Option>
                <Select.Option value="linkedin" label="LinkedIn" disabled>
                  <span className="plan-upgrade-select-option">
                    <span className="plan-upgrade-select-option__label">LinkedIn</span>
                    <PlanUpgradeTag variant="tag" />
                  </span>
                </Select.Option>
                <Select.Option value="call" label="Call" disabled>
                  <span className="plan-upgrade-select-option">
                    <span className="plan-upgrade-select-option__label">Call</span>
                    <PlanUpgradeTag variant="tag" />
                  </span>
                </Select.Option>
              </Select>
            </div>
            <div style={{ marginTop: 24 }}>
              <Text style={{ display: 'block', marginBottom: 8, ...sectionTitleStyle }}>Outreach Strategy</Text>
              <Select
                value={outreachStrategy}
                onChange={(value) => {
                  setOutreachStrategy(value)
                  persistPreferences(
                    collectPreferences(
                      channel,
                      value,
                      riskHighOnly,
                      confidenceHighOnly,
                      personalisationSettings,
                    ),
                  )
                }}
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
                  persistPreferences(
                    collectPreferences(
                      channel,
                      outreachStrategy,
                      riskHighOnly,
                      confidenceHighOnly,
                      personalisationSettings,
                    ),
                    sequenceSelection,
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
                    onChange={(checked) => {
                      setRiskHighOnly(checked)
                      persistPreferences(
                        collectPreferences(
                          channel,
                          outreachStrategy,
                          checked,
                          confidenceHighOnly,
                          personalisationSettings,
                        ),
                      )
                    }}
                  />
                </Space>
                <Space size={8} align="center">
                  <Text>Confidence</Text>
                  <Switch
                    checkedChildren="High"
                    unCheckedChildren="All"
                    checked={confidenceHighOnly}
                    onChange={(checked) => {
                      setConfidenceHighOnly(checked)
                      persistPreferences(
                        collectPreferences(
                          channel,
                          outreachStrategy,
                          riskHighOnly,
                          checked,
                          personalisationSettings,
                        ),
                      )
                    }}
                  />
                </Space>
              </Space>
            </div>
            <div style={{ marginTop: 24 }}>
              <Text style={{ display: 'block', marginBottom: 4, ...sectionTitleStyle }}>Personalisation</Text>
              <Text type="secondary" style={{ display: 'block', marginBottom: 12, fontSize: 13 }}>
                Personalisation level
              </Text>
              <Select
                value={activePersonalisationLevel}
                optionLabelProp="label"
                disabled={formulating || creating}
                style={{ width: goalsSelectWidth, maxWidth: '100%' }}
                onChange={handlePersonalisationLevelChange}
                popupClassName="plan-upgrade-select-dropdown"
              >
                {PERSONALISATION_LEVELS.map((level) => {
                  const allowed = personalisationLevelAllowed(level, planAllowsPersonalisationPicker)
                  return (
                    <Select.Option key={level} value={level} label={level} disabled={!allowed}>
                      <span className="plan-upgrade-select-option">
                        <span className="plan-upgrade-select-option__label">{level}</span>
                        {!allowed ? <PlanUpgradeTag variant="tag" /> : null}
                      </span>
                    </Select.Option>
                  )
                })}
              </Select>
            </div>
          </Card>
        </Space>
      ),
    },
    {
      key: 'people',
      label: 'People',
      disabled: !peopleTabReady,
      children: (
        <div className="edit-panel-people-tab">
          <div className="edit-panel-people-toolbar">
            <CampaignPeopleScopeFields disabled className="edit-panel-people-toolbar__scopes" />
            <div className="edit-panel-people-toolbar__actions">
              <Button type="primary" onClick={() => setAddPeopleOpen(true)}>
                + Add People
              </Button>
              <Button
                className="force-primary-btn"
                type="primary"
                loading={formulating}
                disabled={targetedPeopleCount < 1 || !goal.trim() || formulating || creating}
                onClick={handleContinueToMessaging}
              >
                {formulating
                  ? messagingFormulated
                    ? 'Regenerating…'
                    : 'Formulating…'
                  : 'Continue to Messaging'}
              </Button>
            </div>
          </div>
          <PeoplePanel
            accountId={accountId}
            projectId={projectId}
            dense
            hideAddButton
            addPeopleOpen={addPeopleOpen}
            onAddPeopleOpenChange={setAddPeopleOpen}
            onChanged={() => reloadPeople()}
          />
        </div>
      ),
    },
    {
      key: 'messaging',
      label: 'Messaging',
      disabled: !messagingTabReady,
      children: (
        <Space orientation="vertical" size={24} style={{ width: '100%' }}>
          {messagingStale ? (
            <Alert
              type="warning"
              showIcon
              title="Goal changed since messaging was last generated"
              description="Regenerate messaging to match your updated goal, then create the campaign."
            />
          ) : null}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
            <Button
              className="force-primary-btn"
              type="primary"
              loading={formulating}
              disabled={!goal.trim() || !peopleStepCompleted || formulating || creating || launched}
              onClick={handleFormulate}
            >
              {formulating
                ? 'Formulating'
                : messagingStale || messagingFormulated
                  ? 'Regenerate Messaging'
                  : 'Formulate Messaging'}
            </Button>
            <Button
              type="primary"
              loading={creating}
              disabled={
                !messagingFormulated || messagingStale || creating || formulating || launched
              }
              onClick={handleCreateCampaigns}
            >
              {creating
                ? 'Creating'
                : sequencesUpToDate
                  ? 'View Campaign'
                  : 'Create Campaign'}
            </Button>
          </div>

          {!messagingFormulated && !formulating ? (
            <Text type="secondary">
              Click <Text strong>Formulate Messaging</Text> to generate relevant signals and strategy for
              this account.
            </Text>
          ) : null}

          {!useAccountLevelMessagingUi ? (
            <Space size={8}>
              <Text strong>Department</Text>
              <Select
                value={departmentFilter}
                onChange={setDepartmentFilter}
                style={{ minWidth: 180 }}
                options={[{ value: 'All', label: 'All' }, ...DEPARTMENTS.map((d) => ({ value: d, label: d }))]}
              />
            </Space>
          ) : null}

          {useAccountLevelMessagingUi
            ? (() => {
                const content = messagingContent[ACCOUNT_MESSAGING_KEY]
                if (!content?.strategy) return null
                const signals = Array.isArray(content.relevantSignals) ? content.relevantSignals : []
                const department = ACCOUNT_MESSAGING_KEY
                return (
                  <Card
                    key={department}
                    title={<Text style={{ color: brandNavy, fontSize: 18 }}>Account</Text>}
                    extra={<DepartmentAvatars people={targetedPeople} />}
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
              })()
            : departments.map((department) => {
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
      disabled: !campaignTabAccessible,
      children: (
        <Space orientation="vertical" size={24} style={{ width: '100%' }}>
          <div className="edit-panel-campaign-toolbar">
            {lockCampaignScopeFilters ? (
              <CampaignPeopleScopeFields
                disabled
                className="edit-panel-campaign-toolbar__filters edit-panel-campaign-toolbar__scopes"
              />
            ) : campaignDepartmentsWithRecipients.length > 0 ? (
              <Space size="middle" wrap className="edit-panel-campaign-toolbar__filters">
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
            ) : (
              <span />
            )}
            <Tooltip title={!planAllowsLaunch && !launched ? PLAN_UPGRADE_TOOLTIP : undefined}>
              <Button
                type="primary"
                className="edit-panel-campaign-toolbar__launch"
                disabled={!planAllowsLaunch || launched}
                loading={launching}
                onClick={planAllowsLaunch && !launched ? handleLaunch : undefined}
              >
                <span className="edit-panel-campaign-toolbar__launch-inner">
                  {launched ? 'Launched' : 'Launch Campaign'}
                  {!planAllowsLaunch && !launched ? (
                    <PlanUpgradeTag variant="icon" title={null} />
                  ) : null}
                </span>
              </Button>
            </Tooltip>
          </div>

          {!showCampaignContent ? (
            <Alert
              type="info"
              showIcon
              title="No campaign recipients yet"
              description={
                lockCampaignScopeFilters
                  ? 'Target people on this account to view the campaign sequence.'
                  : 'Target people in Fulfillment, Distribution, or C-Suite to view campaigns for those segments.'
              }
            />
          ) : (
            <>
              <Card title="Summary">
                <div style={{ border: `1px solid ${accentTintBorder}`, borderRadius: 8 }}>
                  <Descriptions
                    column={1}
                    size="small"
                    bordered
                    styles={{ label: { width: '1%', whiteSpace: 'nowrap' } }}
                  >
                    <Descriptions.Item label="Messaging Strategy">
                      {campaignStrategyBlock?.strategy ?? '-'}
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
                <SequenceTimeline
                  sequence={sequence}
                  onWaitDaysChange={handleWaitChange}
                  onEmailChange={handleEmailChange}
                  readOnly={launched}
                />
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
      {actionError ? (
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            color: '#cf1322',
            fontWeight: 600,
            fontSize: 14,
            lineHeight: 1.4,
          }}
        >
          <ExclamationCircleOutlined style={{ fontSize: 15 }} />
          <span>{actionError}</span>
        </div>
      ) : null}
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

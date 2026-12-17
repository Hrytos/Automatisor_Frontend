import {
  ACCOUNT_MESSAGING_KEY,
  DEPARTMENTS,
  derivePersonalisationLevel,
  isAccountLevelMessagingContent,
  normalizePersonalisationSettings,
} from '../constants/campaign.js'

import { EDIT_STEP, STAGE, canOpenCampaignBuilder, stageIndex } from '../workflow.js'



export const CAMPAIGN_STATUS = {

  ACTIVE: 'Active',

  FORMULATING: 'Formulating',

  CREATING: 'Creating',

  READY: 'Ready',

  LAUNCHED: 'Launched',

  FAILED: 'Failed',

  ARCHIVED: 'Archived',

}

export function isCampaignArchived(campaign) {
  return String(campaign?.status || '') === CAMPAIGN_STATUS.ARCHIVED
}

export function isCohortArchived(status) {
  return String(status || '') === CAMPAIGN_STATUS.ARCHIVED
}



const BUSY_STATUSES = new Set([CAMPAIGN_STATUS.FORMULATING, CAMPAIGN_STATUS.CREATING])



export function isCampaignJobBusy(campaign) {

  return BUSY_STATUSES.has(String(campaign?.status || ''))

}



export function hasCompleteMessaging(content) {

  if (!content || typeof content !== 'object') return false

  if (isAccountLevelMessagingContent(content)) return true

  return DEPARTMENTS.every(

    (d) =>

      content[d]?.strategy &&

      Array.isArray(content[d]?.relevantSignals) &&

      content[d].relevantSignals.length > 0,

  )

}



/** Messaging exists but campaign.goal no longer matches metadata.builder.goalSnapshot. */
export function isMessagingStale(campaign, messagingContent, goalText) {
  const content =
    messagingContent !== undefined ? messagingContent : campaign?.messagingContent
  if (!hasCompleteMessaging(content)) return false
  const snapshot = normalizeCampaignMetadata(campaign?.metadata).builder.goalSnapshot
  const current = String(
    goalText !== undefined ? goalText : campaign?.goal ?? '',
  ).trim()
  if (!snapshot) return false
  return current !== String(snapshot).trim()
}

function normalizeSequenceSelectionForFingerprint(raw) {
  const min = Number(raw?.min ?? 3)
  const max = Number(raw?.max ?? 5)
  const lo = Number.isFinite(min) ? min : 3
  const hi = Number.isFinite(max) ? max : 5
  return { min: Math.min(lo, hi), max: Math.max(lo, hi) }
}

function fingerprintRelevantSignal(row) {
  if (!row || typeof row !== 'object') return null
  const scope = row.scope === 'Site' || row.facility ? 'Site' : 'Account'
  const signal = String(row.signal || row.title || '').trim()
  const description = String(row.description || '').trim()
  if (!signal && !description) return null
  return {
    signal,
    scope,
    risk: String(row.risk || 'Medium').trim(),
    description,
    costOfNotAutomating: String(row.costOfNotAutomating || '').trim(),
    confidence: String(row.confidence || 'Medium').trim(),
  }
}

function messagingBlockFingerprint(block) {
  if (!block || typeof block !== 'object') return ''
  const strategy = String(block.strategy || '').trim()
  const signals = (Array.isArray(block.relevantSignals) ? block.relevantSignals : [])
    .map(fingerprintRelevantSignal)
    .filter(Boolean)
    .sort((a, b) => a.signal.localeCompare(b.signal) || a.description.localeCompare(b.description))
  return JSON.stringify({ strategy, signals })
}

/** Stable hash of strategy + relevant signals (account or all departments). */
export function messagingInputsFingerprint(content) {
  if (!content || typeof content !== 'object') return ''
  if (isAccountLevelMessagingContent(content)) {
    return messagingBlockFingerprint(content[ACCOUNT_MESSAGING_KEY])
  }
  return DEPARTMENTS.map((d) => `${d}:${messagingBlockFingerprint(content[d])}`).join('|')
}

export function sequenceBuildFingerprint({
  goal,
  messagingContent,
  sequenceSelection,
  targetPeopleKeys,
} = {}) {
  const goalPart = String(goal || '').trim()
  const messagingPart = messagingInputsFingerprint(messagingContent)
  const { min, max } = normalizeSequenceSelectionForFingerprint(sequenceSelection)
  const targetsPart = String(targetPeopleKeys || '').trim()
  return [goalPart, messagingPart, `${min}-${max}`, targetsPart].join('::')
}

function storedMessagingSequenceFingerprint(builder) {
  if (!builder || typeof builder !== 'object') return null
  if (builder.messagingSequenceFingerprint) return builder.messagingSequenceFingerprint
  const full = builder.sequenceBuildFingerprint
  if (!full || typeof full !== 'string') return null
  const parts = full.split('::')
  return parts.length >= 2 ? parts[1] : null
}

/** Sequences were generated (in snapshot, metadata, or campaign status). */
export function campaignHasGeneratedSequences(campaign) {
  if (hasCampaignSequenceBundle(campaign?.campaignSequence)) return true
  const meta = normalizeCampaignMetadata(campaign?.metadata).builder
  if (meta.sequencesGenerated) return true
  const status = String(campaign?.status || CAMPAIGN_STATUS.ACTIVE)
  return status === CAMPAIGN_STATUS.READY || status === CAMPAIGN_STATUS.LAUNCHED
}

/**
 * Sequences in DB still match current messaging (signals/strategy).
 * Pace and target-people changes do not force regeneration.
 */
export function isSequenceBuildCurrent(
  campaign,
  { messagingContent, goalText } = {},
) {
  const content =
    messagingContent !== undefined ? messagingContent : campaign?.messagingContent
  const goal = String(
    goalText !== undefined ? goalText : campaign?.goal ?? '',
  ).trim()
  if (isMessagingStale(campaign, content, goal)) return false
  if (!hasCompleteMessaging(content)) return false
  if (!campaignHasGeneratedSequences(campaign)) return false

  const currentMessagingFp = messagingInputsFingerprint(content)
  const builder = normalizeCampaignMetadata(campaign?.metadata).builder
  const storedMessagingFp = storedMessagingSequenceFingerprint(builder)
  if (storedMessagingFp) return storedMessagingFp === currentMessagingFp

  return messagingInputsFingerprint(campaign?.messagingContent) === currentMessagingFp
}

/** People step marked complete in builder, or downstream work already started. */
export function isPeopleStepCompleted(campaign, messagingContent) {
  const content =
    messagingContent !== undefined ? messagingContent : campaign?.messagingContent
  if (hasCompleteMessaging(content)) return true
  if (hasCampaignSequenceBundle(campaign?.campaignSequence)) return true
  const meta = normalizeCampaignMetadata(campaign?.metadata)
  return Boolean(meta.builder.peopleStepCompleted)
}



export function hasCampaignSequenceBundle(raw) {

  if (!raw || typeof raw !== 'object') return false

  if (Array.isArray(raw.campaigns) && raw.campaigns.length > 0) return true

  return false

}



/** Saved campaign row — user already started or finished builder work. */
export function hasPersistedCampaignBuilderWork(campaign) {
  if (!campaign || isCampaignArchived(campaign)) return false
  const status = String(campaign.status || CAMPAIGN_STATUS.ACTIVE)
  if (
    status === CAMPAIGN_STATUS.READY ||
    status === CAMPAIGN_STATUS.LAUNCHED ||
    status === CAMPAIGN_STATUS.FAILED ||
    status === CAMPAIGN_STATUS.FORMULATING ||
    status === CAMPAIGN_STATUS.CREATING
  ) {
    return true
  }
  if (String(campaign.goal || '').trim()) return true
  if (hasCompleteMessaging(campaign.messagingContent)) return true
  if (hasCampaignSequenceBundle(campaign.campaignSequence)) return true
  const meta = normalizeCampaignMetadata(campaign?.metadata)
  return Boolean(meta.builder.peopleStepCompleted)
}



/** Minimum workflow stage implied by a persisted campaign (session stage sync). */
export function inferCampaignWorkflowStageFromRecord(campaign) {
  if (!hasPersistedCampaignBuilderWork(campaign)) return null
  const status = String(campaign.status || '')
  if (status === CAMPAIGN_STATUS.LAUNCHED) return STAGE.LAUNCH_CAMPAIGN
  if (status === CAMPAIGN_STATUS.READY || hasCampaignSequenceBundle(campaign.campaignSequence)) {
    return STAGE.LAUNCH_CAMPAIGN
  }
  return STAGE.PEOPLE_READY
}



/** Create / Edit panel — session stage or persisted campaign. */
export function canAccessCampaignBuilder({ stage, campaign } = {}) {
  if (canOpenCampaignBuilder(stage)) return true
  return hasPersistedCampaignBuilderWork(campaign)
}



function maxWorkflowStage(a, b) {
  if (!a) return b
  if (!b) return a
  return stageIndex(a) >= stageIndex(b) ? a : b
}



/** Merge portfolio inference with saved campaign progress. */
export function resolveAccountWorkflowStage({ portfolioStage, campaign }) {
  const fromCampaign = inferCampaignWorkflowStageFromRecord(campaign)
  return maxWorkflowStage(portfolioStage, fromCampaign)
}



export function normalizeCampaignMetadata(raw) {

  const meta = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}

  const builder = meta.builder && typeof meta.builder === 'object' ? meta.builder : {}

  const preferences = meta.preferences && typeof meta.preferences === 'object' ? meta.preferences : {}

  return {

    builder: {

      goalSnapshot: builder.goalSnapshot ?? null,

      contextAccountId: builder.contextAccountId ?? null,

      activeTab: builder.activeTab ?? null,

      jobStartedAt: builder.jobStartedAt ?? null,

      error: builder.error ?? null,

      peopleStepCompleted: Boolean(builder.peopleStepCompleted),

      sequenceBuildFingerprint: builder.sequenceBuildFingerprint ?? null,

      messagingSequenceFingerprint: builder.messagingSequenceFingerprint ?? null,

      sequencesGenerated: Boolean(builder.sequencesGenerated),

    },

    preferences: {

      channel: preferences.channel ?? 'email',

      outreachStrategy: preferences.outreachStrategy ?? 'single',

      riskHighOnly: Boolean(preferences.riskHighOnly),

      confidenceHighOnly: Boolean(preferences.confidenceHighOnly),

      personalisationLevel: preferences.personalisationLevel ?? 'Account',

      personalisationSettings: preferences.personalisationSettings ?? null,

    },

  }

}



export function mergeCampaignMetadata(existing, partial) {

  const base = normalizeCampaignMetadata(existing)

  const next = partial && typeof partial === 'object' ? partial : {}

  return {

    builder: { ...base.builder, ...(next.builder || {}) },

    preferences: { ...base.preferences, ...(next.preferences || {}) },

  }

}



function editStepToTab(step) {

  if (step === EDIT_STEP.MESSAGING) return 'messaging'

  if (step === EDIT_STEP.CAMPAIGN || step === EDIT_STEP.LAUNCHED) return 'campaign'

  if (step === EDIT_STEP.PEOPLE) return 'people'

  return 'goals'

}



export function getCampaignContextAccountId(campaign) {

  return normalizeCampaignMetadata(campaign?.metadata).builder.contextAccountId

}



export function campaignHasStarted(campaign) {

  const status = String(campaign?.status || CAMPAIGN_STATUS.ACTIVE)

  if (isCampaignJobBusy(campaign)) return true

  if (status === CAMPAIGN_STATUS.READY || status === CAMPAIGN_STATUS.LAUNCHED || status === CAMPAIGN_STATUS.FAILED) {

    return true

  }

  if (String(campaign?.goal || '').trim()) return true

  if (hasCompleteMessaging(campaign?.messagingContent)) return true

  if (hasCampaignSequenceBundle(campaign?.campaignSequence)) return true

  return Boolean(getCampaignContextAccountId(campaign))

}



/** Each account row owns its own campaign row — always applicable when rendering that row. */

export function campaignAppliesToAccount(_campaign, accountId) {

  return Boolean(accountId)

}



export function inferEditStep(campaign) {

  const status = String(campaign?.status || CAMPAIGN_STATUS.ACTIVE)

  if (status === CAMPAIGN_STATUS.LAUNCHED) return EDIT_STEP.LAUNCHED

  if (hasCampaignSequenceBundle(campaign?.campaignSequence)) return EDIT_STEP.CAMPAIGN

  if (hasCompleteMessaging(campaign?.messagingContent)) return EDIT_STEP.MESSAGING

  if (isPeopleStepCompleted(campaign)) return EDIT_STEP.MESSAGING

  const goal = String(campaign?.goal || '').trim()
  if (goal) return EDIT_STEP.PEOPLE

  return EDIT_STEP.GOALS

}



/** Table campaign column action from this account's campaign row. */

export function inferCampaignTableAction(campaign, _accountId) {

  const status = String(campaign?.status || CAMPAIGN_STATUS.ACTIVE)

  if (status === CAMPAIGN_STATUS.ARCHIVED) return 'archived'

  if (isCampaignJobBusy(campaign)) return 'creating'

  if (status === CAMPAIGN_STATUS.LAUNCHED) return 'in_progress'

  if (status === CAMPAIGN_STATUS.READY || hasCampaignSequenceBundle(campaign?.campaignSequence)) {

    return 'launch'

  }

  return 'create'

}



export function resolveCampaignPanelFromCampaign(campaign) {

  const meta = normalizeCampaignMetadata(campaign?.metadata)

  const editStep = inferEditStep(campaign)

  const status = String(campaign?.status || CAMPAIGN_STATUS.ACTIVE)

  const selection = campaign?.sequenceSelection || { min: 3, max: 5 }



  let panelStatus = 'idle'

  if (status === CAMPAIGN_STATUS.FORMULATING) panelStatus = 'formulating'

  else if (status === CAMPAIGN_STATUS.CREATING) panelStatus = 'creating'

  else if (status === CAMPAIGN_STATUS.LAUNCHED) panelStatus = 'launched'

  else if (hasCampaignSequenceBundle(campaign?.campaignSequence)) panelStatus = 'ready_campaign'

  else if (hasCompleteMessaging(campaign?.messagingContent)) panelStatus = 'ready_messaging'



  const activeTab = meta.builder.activeTab || editStepToTab(editStep)



  return {

    editStep,

    activeTab,

    goalAtFormulate: meta.builder.goalSnapshot,

    sequenceSelection: selection,

    status: panelStatus,

    error: meta.builder.error,

    preferences: meta.preferences,

    peopleStepCompleted: isPeopleStepCompleted(campaign),

  }

}



export function isAnyCampaignJobBusy(campaigns) {

  return (campaigns || []).some(isCampaignJobBusy)

}

/** Stable key for cohort poll + EditPanel — ignores object identity / latestUpdate-only noise. */
export function campaignBuilderSyncRevision(campaign) {
  if (!campaign) return ''
  const meta = normalizeCampaignMetadata(campaign.metadata)
  const builder = meta.builder || {}
  let messagingKey = ''
  let sequenceKey = ''
  try {
    messagingKey = JSON.stringify(campaign.messagingContent || {})
  } catch {
    messagingKey = ''
  }
  try {
    sequenceKey = JSON.stringify(campaign.campaignSequence ?? campaign.campaign_sequence ?? null)
  } catch {
    sequenceKey = ''
  }
  return [
    campaign.campaignId,
    campaign.status,
    String(campaign.goal || '').trim(),
    builder.jobStartedAt,
    builder.error,
    // builder.activeTab is left out on purpose. The saved tab coming back from a
    // tab-click save must not reset the panel or pull it back to an older tab.
    // Jobs that move the tab also change status or messaging, which are here.
    builder.peopleStepCompleted,
    builder.goalSnapshot,
    builder.messagingSequenceFingerprint,
    builder.sequencesGenerated,
    messagingKey,
    sequenceKey,
    JSON.stringify(campaign.sequenceSelection || null),
  ].join('|')
}

export function campaignsByAccountRevision(byAccount) {
  if (!byAccount || typeof byAccount !== 'object') return ''
  return Object.keys(byAccount)
    .sort()
    .map((id) => `${id}:${campaignBuilderSyncRevision(byAccount[id])}`)
    .join(';')
}



export function hasAnyFailedCampaign(campaigns) {

  return (campaigns || []).some((c) => String(c.status) === CAMPAIGN_STATUS.FAILED)

}

/** Map accountId -> campaign row for table rendering. */
export function indexCampaignsByAccountId(campaigns) {
  const map = {}
  for (const campaign of campaigns || []) {
    const accountId = getCampaignContextAccountId(campaign)
    if (accountId) map[String(accountId)] = campaign
  }
  return map
}

export function getCampaignPersonalisationLevel(campaign) {
  const meta = normalizeCampaignMetadata(campaign?.metadata)
  const settings = normalizePersonalisationSettings(
    meta.preferences.personalisationSettings,
    meta.preferences.personalisationLevel,
  )
  return derivePersonalisationLevel(settings) || 'Account'
}

export function getCohortPersonalisationLevel(campaigns) {
  const rows = campaigns || []
  if (!rows.length) return 'Account'
  const levels = rows.map(getCampaignPersonalisationLevel)
  const unique = [...new Set(levels)]
  if (unique.length === 1) return unique[0]
  return 'Mixed'
}

function applyCohortHeader(row, { projectName = '', cohortContext = null } = {}) {
  const ctx = cohortContext || {}
  const team = row.team?.length ? row.team : ctx.team || []
  return {
    ...row,
    projectId: row.projectId || ctx.projectId || null,
    name: row.name || projectName || ctx.projectName || 'Cohort',
    teamName: row.teamName || ctx.teamName || '',
    team,
    startedOn: row.startedOn ?? ctx.startedOn ?? null,
    latestUpdate: row.latestUpdate || ctx.latestUpdate || '',
    tags: row.tags || [],
  }
}

/** Cohort card summary across all account campaigns. */
export function summarizeCohortCampaigns(campaigns, { projectName = '', cohortContext = null } = {}) {
  const rows = campaigns || []
  const headerOpts = { projectName, cohortContext }

  if (!rows.length) {
    return applyCohortHeader(
      {
        campaignId: null,
        projectId: null,
        name: projectName || 'Cohort',
        status: CAMPAIGN_STATUS.ACTIVE,
        personalisationLevel: 'Account',
        tags: [],
        teamName: '',
        team: [],
        startedOn: null,
        latestUpdate: '',
        goal: '',
        messagingContent: {},
        campaignSequence: [],
        sequenceSelection: null,
        engagementHeatmap: null,
        metadata: {},
      },
      headerOpts,
    )
  }

  const cohortPersonalisationLevel = getCohortPersonalisationLevel(rows)

  const base = applyCohortHeader(
    { ...rows[0], personalisationLevel: cohortPersonalisationLevel },
    headerOpts,
  )
  const busy = rows.find((c) => isCampaignJobBusy(c))
  if (busy) {
    return applyCohortHeader(
      {
        ...base,
        status: busy.status,
        latestUpdate: busy.latestUpdate || base.latestUpdate,
        personalisationLevel: cohortPersonalisationLevel,
      },
      headerOpts,
    )
  }

  const failed = rows.filter((c) => String(c.status) === CAMPAIGN_STATUS.FAILED)
  if (failed.length) {
    const errors = failed
      .map((c) => mergeCampaignMetadata(c.metadata, {}).builder.error)
      .filter(Boolean)
    return applyCohortHeader(
      {
        ...base,
        status: CAMPAIGN_STATUS.FAILED,
        latestUpdate: errors[0] || base.latestUpdate,
        personalisationLevel: cohortPersonalisationLevel,
        metadata: {
          ...base.metadata,
          builder: {
            ...(mergeCampaignMetadata(base.metadata, {}).builder || {}),
            error: errors.length > 1 ? `${failed.length} account campaigns need attention` : errors[0] || null,
          },
        },
      },
      headerOpts,
    )
  }

  const allLaunched = rows.every((c) => String(c.status) === CAMPAIGN_STATUS.LAUNCHED)
  if (allLaunched) {
    return applyCohortHeader(
      { ...base, status: CAMPAIGN_STATUS.LAUNCHED, personalisationLevel: cohortPersonalisationLevel },
      headerOpts,
    )
  }

  const ready = rows.filter(
    (c) => String(c.status) === CAMPAIGN_STATUS.READY || String(c.status) === CAMPAIGN_STATUS.LAUNCHED,
  )
  if (ready.length) {
    return applyCohortHeader(
      {
        ...base,
        status: ready.length === rows.length ? CAMPAIGN_STATUS.READY : CAMPAIGN_STATUS.ACTIVE,
        latestUpdate: ready[0].latestUpdate || base.latestUpdate,
        personalisationLevel: cohortPersonalisationLevel,
      },
      headerOpts,
    )
  }

  return applyCohortHeader({ ...base, personalisationLevel: cohortPersonalisationLevel }, headerOpts)
}


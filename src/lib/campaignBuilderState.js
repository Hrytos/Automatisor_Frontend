import { DEPARTMENTS } from '../constants/campaign.js'

import { EDIT_STEP } from '../workflow.js'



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

  return DEPARTMENTS.every(

    (d) =>

      content[d]?.strategy &&

      Array.isArray(content[d]?.relevantSignals) &&

      content[d].relevantSignals.length > 0,

  )

}



export function hasCampaignSequenceBundle(raw) {

  if (!raw || typeof raw !== 'object') return false

  if (Array.isArray(raw.campaigns) && raw.campaigns.length > 0) return true

  return false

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

    },

    preferences: {

      channel: preferences.channel ?? 'email',

      outreachStrategy: preferences.outreachStrategy ?? 'single',

      riskHighOnly: Boolean(preferences.riskHighOnly),

      confidenceHighOnly: Boolean(preferences.confidenceHighOnly),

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

  }

}



export function isAnyCampaignJobBusy(campaigns) {

  return (campaigns || []).some(isCampaignJobBusy)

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

  const base = applyCohortHeader({ ...rows[0] }, headerOpts)
  const busy = rows.find((c) => isCampaignJobBusy(c))
  if (busy) {
    return applyCohortHeader(
      { ...base, status: busy.status, latestUpdate: busy.latestUpdate || base.latestUpdate },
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
  if (allLaunched) return applyCohortHeader({ ...base, status: CAMPAIGN_STATUS.LAUNCHED }, headerOpts)

  const ready = rows.filter(
    (c) => String(c.status) === CAMPAIGN_STATUS.READY || String(c.status) === CAMPAIGN_STATUS.LAUNCHED,
  )
  if (ready.length) {
    return applyCohortHeader(
      {
        ...base,
        status: ready.length === rows.length ? CAMPAIGN_STATUS.READY : CAMPAIGN_STATUS.ACTIVE,
        latestUpdate: ready[0].latestUpdate || base.latestUpdate,
      },
      headerOpts,
    )
  }

  return applyCohortHeader(base, headerOpts)
}


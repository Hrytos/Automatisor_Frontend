import {

  getCampaignForProjectAccount,

  listCampaignsForProject,

  patchCampaignForProjectAccount,

  summarizeCohortCampaigns,

} from '../api/campaigns.js'

import { formulateMessaging, createAllCampaigns } from './openaiGenerate.js'

import {

  CAMPAIGN_STATUS,

  hasCampaignSequenceBundle,

  hasCompleteMessaging,

  isCampaignJobBusy,

  campaignHasGeneratedSequences,

  isSequenceBuildCurrent,

  mergeCampaignMetadata,

  messagingInputsFingerprint,

  sequenceBuildFingerprint,

} from '../lib/campaignBuilderState.js'



const inflight = new Map()

const snapshots = new Map()

const listeners = new Set()



function snapshotKey(projectId, accountId) {

  return `${String(projectId)}:${String(accountId)}`

}



function notify() {

  listeners.forEach((listener) => listener())

}



export function subscribeCampaignBuilder(listener) {

  listeners.add(listener)

  return () => listeners.delete(listener)

}



export function getCampaignBuilderSnapshot(projectId, accountId) {

  if (!projectId || !accountId) return null

  return snapshots.get(snapshotKey(projectId, accountId)) || null

}



function snapshotRevision(campaign) {
  if (!campaign) return ''
  return [
    campaign.campaignId,
    campaign.status,
    campaign.goal,
    campaign.latestUpdate,
    campaign.metadata?.builder?.jobStartedAt,
    campaign.metadata?.builder?.error,
  ].join('|')
}

export function setCampaignBuilderSnapshot(projectId, accountId, campaign, { silent = false } = {}) {
  if (!projectId || !accountId) return
  const key = snapshotKey(projectId, accountId)
  if (snapshotRevision(snapshots.get(key)) === snapshotRevision(campaign)) return
  snapshots.set(key, campaign)
  if (!silent) notify()
}



export async function refreshCampaignBuilder(projectId, accountId) {

  const campaign = await getCampaignForProjectAccount(projectId, accountId)

  setCampaignBuilderSnapshot(projectId, accountId, campaign)

  return campaign

}



export async function refreshAllCampaignBuilders(projectId) {

  const campaigns = await listCampaignsForProject(projectId)

  for (const campaign of campaigns) {

    const accountId = mergeCampaignMetadata(campaign.metadata, {}).builder.contextAccountId

    if (accountId) setCampaignBuilderSnapshot(projectId, accountId, campaign)

  }

  return summarizeCohortCampaigns(campaigns)

}



/**

 * After refresh: if status is busy but artifacts exist (or job was lost), reconcile.

 */

export async function reconcileCampaignBuilderState(projectId, accountId) {

  let campaign = await getCampaignForProjectAccount(projectId, accountId)

  if (!campaign.campaignId) {

    setCampaignBuilderSnapshot(projectId, accountId, campaign)

    return campaign

  }



  const key = snapshotKey(projectId, accountId)

  if (!isCampaignJobBusy(campaign) || inflight.has(key)) {

    setCampaignBuilderSnapshot(projectId, accountId, campaign)

    return campaign

  }



  const meta = mergeCampaignMetadata(campaign.metadata, {})



  if (campaign.status === CAMPAIGN_STATUS.FORMULATING && hasCompleteMessaging(campaign.messagingContent)) {

    campaign = await patchAccountCampaign(
      projectId,
      accountId,
      { status: CAMPAIGN_STATUS.ACTIVE, metadata: { builder: { ...meta.builder, error: null } } },
      campaign,
    )

    setCampaignBuilderSnapshot(projectId, accountId, campaign)

    return campaign

  }



  if (campaign.status === CAMPAIGN_STATUS.CREATING && hasCampaignSequenceBundle(campaign.campaignSequence)) {

    campaign = await patchAccountCampaign(
      projectId,
      accountId,
      {
        status: CAMPAIGN_STATUS.READY,
        metadata: { builder: { ...meta.builder, error: null, activeTab: 'campaign' } },
      },
      campaign,
    )

    setCampaignBuilderSnapshot(projectId, accountId, campaign)

    return campaign

  }



  campaign = await patchAccountCampaign(
    projectId,
    accountId,
    {
      status: CAMPAIGN_STATUS.FAILED,
      metadata: {
        builder: {
          ...meta.builder,
          error: 'Previous job was interrupted. Open Create and try again.',
        },
      },
    },
    campaign,
  )

  setCampaignBuilderSnapshot(projectId, accountId, campaign)

  return campaign

}



export async function reconcileAllCampaignBuilderStates(projectId) {

  const campaigns = await listCampaignsForProject(projectId)

  const reconciled = []

  for (const row of campaigns) {

    const accountId = mergeCampaignMetadata(row.metadata, {}).builder.contextAccountId

    if (!accountId) continue

    reconciled.push(await reconcileCampaignBuilderState(projectId, accountId))

  }

  return summarizeCohortCampaigns(reconciled.length ? reconciled : campaigns)

}



export async function saveCampaignPreferences(projectId, accountId, preferences, { sequenceSelection } = {}) {

  const campaign = await ensureSnapshot(projectId, accountId)

  const patch = { metadata: { preferences } }

  if (sequenceSelection) patch.sequence_selection = sequenceSelection

  const updated = await patchAccountCampaign(projectId, accountId, patch, campaign)

  setCampaignBuilderSnapshot(projectId, accountId, updated)

  return updated

}



async function ensureSnapshot(projectId, accountId) {

  const cached = getCampaignBuilderSnapshot(projectId, accountId)

  if (cached?.campaignId) return cached

  return refreshCampaignBuilder(projectId, accountId)

}

async function patchAccountCampaign(projectId, accountId, patch, campaign) {

  const base = campaign?.campaignId ? campaign : await ensureSnapshot(projectId, accountId)

  return patchCampaignForProjectAccount(projectId, accountId, patch, { knownCampaign: base })

}



function guardNotBusy(projectId, accountId, campaign) {

  const key = snapshotKey(projectId, accountId)

  if (inflight.has(key)) {

    throw new Error('A campaign job is already running for this account')

  }

  if (isCampaignJobBusy(campaign)) {

    throw new Error('A campaign job is already running for this account')

  }

}

function guardNotLaunched(campaign) {
  if (String(campaign?.status || '') === CAMPAIGN_STATUS.LAUNCHED) {
    throw new Error(
      'This campaign is live — goal, messaging, and sequence setup can’t be changed. Add people with emails or edit upcoming sends on the Campaign tab.',
    )
  }
}



export async function startFormulateMessaging(projectId, accountId, { goal, preferences = {} }) {

  const trimmed = String(goal || '').trim()

  if (!trimmed) throw new Error('Add a campaign goal before formulating messaging')



  const campaign = await ensureSnapshot(projectId, accountId)

  guardNotBusy(projectId, accountId, campaign)

  guardNotLaunched(campaign)



  const jobStartedAt = new Date().toISOString()

  let updated = await patchAccountCampaign(
    projectId,
    accountId,
    {
      goal: trimmed,
      status: CAMPAIGN_STATUS.FORMULATING,
      metadata: {
        builder: {
          goalSnapshot: trimmed,
          contextAccountId: accountId,
          jobStartedAt,
          error: null,
          activeTab: 'messaging',
        },
        preferences,
      },
    },
    campaign,
  )

  setCampaignBuilderSnapshot(projectId, accountId, updated)



  const key = snapshotKey(projectId, accountId)

  const job = (async () => {

    try {

      const messaging = await formulateMessaging(accountId, { projectId })

      updated = await patchAccountCampaign(
        projectId,
        accountId,
        {
          status: CAMPAIGN_STATUS.ACTIVE,
          metadata: {
            builder: {
              goalSnapshot: trimmed,
              contextAccountId: accountId,
              jobStartedAt,
              error: null,
              activeTab: 'messaging',
            },
            preferences,
          },
        },
        updated,
      )

      updated = {
        ...updated,
        messagingContent:
          messaging && typeof messaging === 'object' ? messaging : updated.messagingContent,
      }

      setCampaignBuilderSnapshot(projectId, accountId, updated)

      return updated

    } catch (err) {

      updated = await patchAccountCampaign(
        projectId,
        accountId,
        {
          status: CAMPAIGN_STATUS.FAILED,
          metadata: {
            builder: {
              goalSnapshot: trimmed,
              contextAccountId: accountId,
              jobStartedAt,
              error: err.message || 'Failed to formulate messaging',
              activeTab: 'goals',
            },
            preferences,
          },
        },
        updated,
      )

      setCampaignBuilderSnapshot(projectId, accountId, updated)

      throw err

    } finally {

      inflight.delete(key)

    }

  })()



  inflight.set(key, job)

  return job

}



export async function startCreateCampaigns(
  projectId,
  accountId,
  { sequenceSelection, preferences = {}, messagingContent, targetPeopleKeys } = {},
) {

  let campaign = await ensureSnapshot(projectId, accountId)

  guardNotBusy(projectId, accountId, campaign)

  guardNotLaunched(campaign)

  if (
    !hasCampaignSequenceBundle(campaign.campaignSequence) &&
    campaignHasGeneratedSequences(campaign)
  ) {
    campaign = await refreshCampaignBuilder(projectId, accountId)
  }

  const content =
    messagingContent && typeof messagingContent === 'object'
      ? messagingContent
      : campaign.messagingContent

  if (!hasCompleteMessaging(content)) {

    throw new Error('Formulate messaging before creating campaigns')

  }



  const goalSnapshot = mergeCampaignMetadata(campaign.metadata, {}).builder.goalSnapshot

  const currentGoal = String(campaign.goal || '').trim()

  if (goalSnapshot && currentGoal !== goalSnapshot) {

    throw new Error('Goal changed — formulate messaging again before creating campaigns')

  }

  const messagingSequenceFingerprint = messagingInputsFingerprint(content)
  const buildFingerprint = sequenceBuildFingerprint({
    goal: currentGoal,
    messagingContent: content,
    sequenceSelection,
    targetPeopleKeys,
  })

  const builderMetaOnSuccess = {
    goalSnapshot: goalSnapshot || currentGoal,
    contextAccountId: accountId,
    error: null,
    activeTab: 'campaign',
    messagingSequenceFingerprint,
    sequencesGenerated: true,
    sequenceBuildFingerprint: buildFingerprint,
  }

  if (
    isSequenceBuildCurrent(campaign, {
      messagingContent: content,
      goalText: currentGoal,
    })
  ) {
    const meta = mergeCampaignMetadata(campaign.metadata, {})
    let updated = await patchAccountCampaign(
      projectId,
      accountId,
      {
        status: CAMPAIGN_STATUS.READY,
        sequence_selection: sequenceSelection,
        metadata: {
          builder: {
            ...meta.builder,
            ...builderMetaOnSuccess,
            jobStartedAt: meta.builder.jobStartedAt ?? null,
          },
          preferences,
        },
      },
      campaign,
    )
    if (!hasCampaignSequenceBundle(updated.campaignSequence)) {
      updated = await refreshCampaignBuilder(projectId, accountId)
    }
    setCampaignBuilderSnapshot(projectId, accountId, updated)
    return { skipped: true, campaign: updated }
  }



  const jobStartedAt = new Date().toISOString()

  let updated = await patchAccountCampaign(
    projectId,
    accountId,
    {
      sequence_selection: sequenceSelection,
      status: CAMPAIGN_STATUS.CREATING,
      metadata: {
        builder: {
          goalSnapshot: goalSnapshot || currentGoal,
          contextAccountId: accountId,
          jobStartedAt,
          error: null,
          activeTab: 'messaging',
        },
        preferences,
      },
    },
    campaign,
  )

  setCampaignBuilderSnapshot(projectId, accountId, updated)



  const key = snapshotKey(projectId, accountId)

  const job = (async () => {

    try {

      await createAllCampaigns(accountId, { sequenceSelection, projectId })

      const refreshed = await refreshCampaignBuilder(projectId, accountId)

      updated = await patchAccountCampaign(
        projectId,
        accountId,
        {
          status: CAMPAIGN_STATUS.READY,
          sequence_selection: sequenceSelection,
          metadata: {
            builder: {
              goalSnapshot: goalSnapshot || currentGoal,
              contextAccountId: accountId,
              jobStartedAt,
              error: null,
              activeTab: 'campaign',
              ...builderMetaOnSuccess,
            },
            preferences,
          },
        },
        refreshed,
      )

      setCampaignBuilderSnapshot(projectId, accountId, updated)

      import('../api/campaignNotifications.js')
        .then(({ notifyCampaignCreatedTeam }) => notifyCampaignCreatedTeam({ projectId, accountId }))
        .catch((notifyErr) => console.warn('[campaignBuilder] team notification failed', notifyErr))

      return { skipped: false, campaign: updated }

    } catch (err) {

      updated = await patchAccountCampaign(
        projectId,
        accountId,
        {
          status: CAMPAIGN_STATUS.FAILED,
          metadata: {
            builder: {
              goalSnapshot: goalSnapshot || currentGoal,
              contextAccountId: accountId,
              jobStartedAt,
              error: err.message || 'Failed to create campaigns',
              activeTab: 'messaging',
            },
            preferences,
          },
        },
        updated,
      )

      setCampaignBuilderSnapshot(projectId, accountId, updated)

      throw err

    } finally {

      inflight.delete(key)

    }

  })()



  inflight.set(key, job)

  return job

}



export async function startLaunchCampaign(projectId, accountId) {

  const campaign = await ensureSnapshot(projectId, accountId)

  guardNotBusy(projectId, accountId, campaign)



  const today = new Date().toISOString().slice(0, 10)

  const meta = mergeCampaignMetadata(campaign.metadata, {})

  const updated = await patchAccountCampaign(
    projectId,
    accountId,
    {
      status: CAMPAIGN_STATUS.LAUNCHED,
      started_on: campaign.startedOn || today,
      metadata: {
        builder: { ...meta.builder, contextAccountId: accountId, error: null, activeTab: 'campaign' },
      },
    },
    campaign,
  )

  setCampaignBuilderSnapshot(projectId, accountId, updated)

  return updated

}



export async function patchCampaignBuilderTab(projectId, accountId, activeTab) {

  const campaign = await ensureSnapshot(projectId, accountId)

  const meta = mergeCampaignMetadata(campaign.metadata, {})

  const updated = await patchAccountCampaign(
    projectId,
    accountId,
    { metadata: { builder: { ...meta.builder, contextAccountId: accountId, activeTab } } },
    campaign,
  )

  // Silent: the panel already shows this tab. Telling every listener made the whole
  // cohort page and the side panel redraw on each tab click.
  setCampaignBuilderSnapshot(projectId, accountId, updated, { silent: true })

  return updated

}



export async function patchCampaignBuilderFunnel(projectId, accountId, { activeTab, peopleStepCompleted } = {}) {

  const campaign = await ensureSnapshot(projectId, accountId)

  const meta = mergeCampaignMetadata(campaign.metadata, {})

  const builder = { ...meta.builder, contextAccountId: accountId }

  if (activeTab != null) builder.activeTab = activeTab

  if (peopleStepCompleted != null) builder.peopleStepCompleted = Boolean(peopleStepCompleted)

  const updated = await patchAccountCampaign(projectId, accountId, { metadata: { builder } }, campaign)

  setCampaignBuilderSnapshot(projectId, accountId, updated)

  return updated

}



export function isCampaignBuilderInflight(projectId, accountId) {

  return inflight.has(snapshotKey(projectId, accountId))

}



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

  mergeCampaignMetadata,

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

    campaign = await patchCampaignForProjectAccount(projectId, accountId, {

      status: CAMPAIGN_STATUS.ACTIVE,

      metadata: { builder: { ...meta.builder, error: null } },

    })

    setCampaignBuilderSnapshot(projectId, accountId, campaign)

    return campaign

  }



  if (campaign.status === CAMPAIGN_STATUS.CREATING && hasCampaignSequenceBundle(campaign.campaignSequence)) {

    campaign = await patchCampaignForProjectAccount(projectId, accountId, {

      status: CAMPAIGN_STATUS.READY,

      metadata: { builder: { ...meta.builder, error: null, activeTab: 'campaign' } },

    })

    setCampaignBuilderSnapshot(projectId, accountId, campaign)

    return campaign

  }



  campaign = await patchCampaignForProjectAccount(projectId, accountId, {

    status: CAMPAIGN_STATUS.FAILED,

    metadata: {

      builder: {

        ...meta.builder,

        error: 'Previous job was interrupted. Open Create and try again.',

      },

    },

  })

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

  const updated = await patchCampaignForProjectAccount(projectId, accountId, patch)

  setCampaignBuilderSnapshot(projectId, accountId, updated)

  return updated

}



async function ensureSnapshot(projectId, accountId) {

  const cached = getCampaignBuilderSnapshot(projectId, accountId)

  if (cached?.campaignId) return cached

  return refreshCampaignBuilder(projectId, accountId)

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



export async function startFormulateMessaging(projectId, accountId, { goal, preferences = {} }) {

  const trimmed = String(goal || '').trim()

  if (!trimmed) throw new Error('Add a campaign goal before formulating messaging')



  const campaign = await ensureSnapshot(projectId, accountId)

  guardNotBusy(projectId, accountId, campaign)



  const jobStartedAt = new Date().toISOString()

  let updated = await patchCampaignForProjectAccount(projectId, accountId, {

    goal: trimmed,

    status: CAMPAIGN_STATUS.FORMULATING,

    metadata: {

      builder: {

        goalSnapshot: trimmed,

        contextAccountId: accountId,

        jobStartedAt,

        error: null,

        activeTab: 'goals',

      },

      preferences,

    },

  })

  setCampaignBuilderSnapshot(projectId, accountId, updated)



  const key = snapshotKey(projectId, accountId)

  const job = (async () => {

    try {

      await formulateMessaging(accountId, { projectId })

      updated = await patchCampaignForProjectAccount(projectId, accountId, {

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

      })

      setCampaignBuilderSnapshot(projectId, accountId, updated)

      return updated

    } catch (err) {

      updated = await patchCampaignForProjectAccount(projectId, accountId, {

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

      })

      setCampaignBuilderSnapshot(projectId, accountId, updated)

      throw err

    } finally {

      inflight.delete(key)

    }

  })()



  inflight.set(key, job)

  return job

}



export async function startCreateCampaigns(projectId, accountId, { sequenceSelection, preferences = {} }) {

  const campaign = await ensureSnapshot(projectId, accountId)

  guardNotBusy(projectId, accountId, campaign)



  if (!hasCompleteMessaging(campaign.messagingContent)) {

    throw new Error('Formulate messaging before creating campaigns')

  }



  const goalSnapshot = mergeCampaignMetadata(campaign.metadata, {}).builder.goalSnapshot

  const currentGoal = String(campaign.goal || '').trim()

  if (goalSnapshot && currentGoal !== goalSnapshot) {

    throw new Error('Goal changed — formulate messaging again before creating campaigns')

  }



  const jobStartedAt = new Date().toISOString()

  let updated = await patchCampaignForProjectAccount(projectId, accountId, {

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

  })

  setCampaignBuilderSnapshot(projectId, accountId, updated)



  const key = snapshotKey(projectId, accountId)

  const job = (async () => {

    try {

      await createAllCampaigns(accountId, { sequenceSelection, projectId })

      updated = await patchCampaignForProjectAccount(projectId, accountId, {

        status: CAMPAIGN_STATUS.READY,

        metadata: {

          builder: {

            goalSnapshot: goalSnapshot || currentGoal,

            contextAccountId: accountId,

            jobStartedAt,

            error: null,

            activeTab: 'campaign',

          },

          preferences,

        },

      })

      setCampaignBuilderSnapshot(projectId, accountId, updated)

      return updated

    } catch (err) {

      updated = await patchCampaignForProjectAccount(projectId, accountId, {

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

      })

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

  const updated = await patchCampaignForProjectAccount(projectId, accountId, {

    status: CAMPAIGN_STATUS.LAUNCHED,

    started_on: campaign.startedOn || today,

    metadata: {

      builder: { ...meta.builder, contextAccountId: accountId, error: null, activeTab: 'campaign' },

    },

  })

  setCampaignBuilderSnapshot(projectId, accountId, updated)

  return updated

}



export async function patchCampaignBuilderTab(projectId, accountId, activeTab) {

  const campaign = await ensureSnapshot(projectId, accountId)

  const meta = mergeCampaignMetadata(campaign.metadata, {})

  const updated = await patchCampaignForProjectAccount(projectId, accountId, {

    metadata: { builder: { ...meta.builder, contextAccountId: accountId, activeTab } },

  })

  setCampaignBuilderSnapshot(projectId, accountId, updated)

  return updated

}



export function isCampaignBuilderInflight(projectId, accountId) {

  return inflight.has(snapshotKey(projectId, accountId))

}



import assert from 'node:assert/strict'

import {

  CAMPAIGN_STATUS,

  campaignAppliesToAccount,

  hasAnyFailedCampaign,

  hasCampaignSequenceBundle,

  hasCompleteMessaging,

  inferCampaignTableAction,

  inferEditStep,

  isAnyCampaignJobBusy,

  isCampaignJobBusy,

  mergeCampaignMetadata,

  resolveCampaignPanelFromCampaign,
  summarizeCohortCampaigns,

} from '../frontend/src/lib/campaignBuilderState.js'

import { EDIT_STEP } from '../frontend/src/workflow.js'



const messaging = {

  Fulfillment: { strategy: 'S1', relevantSignals: [{ signal: 'a' }] },

  Distribution: { strategy: 'S2', relevantSignals: [{ signal: 'b' }] },

  'C-Suite': { strategy: 'S3', relevantSignals: [{ signal: 'c' }] },

}



assert.equal(isCampaignJobBusy({ status: CAMPAIGN_STATUS.FORMULATING }), true)

assert.equal(isCampaignJobBusy({ status: CAMPAIGN_STATUS.ACTIVE }), false)

assert.equal(hasCompleteMessaging(messaging), true)

assert.equal(hasCompleteMessaging({}), false)

assert.equal(hasCampaignSequenceBundle({ campaigns: [{ department: 'Fulfillment' }] }), true)

assert.equal(hasCampaignSequenceBundle([]), false)



assert.equal(inferEditStep({ messagingContent: messaging }), EDIT_STEP.MESSAGING)

assert.equal(

  inferEditStep({ messagingContent: messaging, campaignSequence: { campaigns: [{}] } }),

  EDIT_STEP.CAMPAIGN,

)

assert.equal(inferEditStep({ status: CAMPAIGN_STATUS.LAUNCHED }), EDIT_STEP.LAUNCHED)



const targetId = 'target-account-id'

const otherId = 'other-account-id'

const targetCampaign = {

  status: CAMPAIGN_STATUS.FORMULATING,

  metadata: { builder: { contextAccountId: targetId } },

}

const otherCampaign = {

  status: CAMPAIGN_STATUS.ACTIVE,

  metadata: { builder: { contextAccountId: otherId } },

}



assert.equal(inferCampaignTableAction(targetCampaign, targetId), 'creating')

assert.equal(inferCampaignTableAction(otherCampaign, otherId), 'create')

assert.equal(campaignAppliesToAccount(otherCampaign, otherId), true)

assert.equal(campaignAppliesToAccount(targetCampaign, targetId), true)



assert.equal(

  inferCampaignTableAction(

    {

      messagingContent: messaging,

      campaignSequence: { campaigns: [{}] },

      status: CAMPAIGN_STATUS.READY,

      metadata: { builder: { contextAccountId: targetId } },

    },

    targetId,

  ),

  'launch',

)

assert.equal(

  inferCampaignTableAction(

    { status: CAMPAIGN_STATUS.LAUNCHED, metadata: { builder: { contextAccountId: targetId } } },

    targetId,

  ),

  'in_progress',

)



const merged = mergeCampaignMetadata(

  { builder: { goalSnapshot: 'old' }, preferences: { channel: 'email' } },

  { builder: { error: 'oops' }, preferences: { riskHighOnly: true } },

)

assert.equal(merged.builder.goalSnapshot, 'old')

assert.equal(merged.builder.error, 'oops')

assert.equal(merged.preferences.channel, 'email')

assert.equal(merged.preferences.riskHighOnly, true)



const panel = resolveCampaignPanelFromCampaign({

  status: CAMPAIGN_STATUS.CREATING,

  goal: 'Grow pipeline',

  messagingContent: messaging,

  sequenceSelection: { min: 4, max: 6 },

  metadata: { builder: { goalSnapshot: 'Grow pipeline', activeTab: 'messaging' } },

})

assert.equal(panel.status, 'creating')

assert.equal(panel.editStep, EDIT_STEP.MESSAGING)

assert.equal(panel.activeTab, 'messaging')

assert.equal(panel.goalAtFormulate, 'Grow pipeline')



assert.equal(isAnyCampaignJobBusy([targetCampaign, otherCampaign]), true)

assert.equal(hasAnyFailedCampaign([{ status: CAMPAIGN_STATUS.FAILED }]), true)



const summary = summarizeCohortCampaigns([

  { status: CAMPAIGN_STATUS.ACTIVE, latestUpdate: 'a', metadata: {} },

  { status: CAMPAIGN_STATUS.FAILED, latestUpdate: 'b', metadata: { builder: { error: 'boom' } } },

])

assert.equal(summary.status, CAMPAIGN_STATUS.FAILED)



console.log('test-campaign-builder-state.mjs: all passed')



import { apiJob, apiPost } from '../lib/apiClient.js'
import { listAccountLevelSignals, listFacilityLevelSignals } from '../api/signals.js'
import { getOrgCompanyNameForActiveTeam } from '../api/workspace.js'
import { setMessagingContent } from '../api/messaging.js'
import { setCampaignSequenceBundle } from '../api/sequence.js'
import { getCampaignForProjectAccount } from '../api/campaigns.js'
import { listProjectPeople } from '../api/people.js'
import { isAccountLevelMessagingContent } from '../constants/campaign.js'
import { getTeamPlanContext } from '../plans/index.js'
import { hasCampaignDepartmentPicker } from '../features/prospect/planCampaign.js'
import { isDepartmentMessagingFormulationEnabled } from '../features/prospect/config.js'

/**
 * Campaign messaging and sequences. Prompts and model calls run in the backend
 * (backend/app/domain/messaging_ai.py); this file gathers the inputs from the cohort and
 * saves what comes back, as before.
 */

async function loadAccountCampaignContext(accountId, projectId) {
  if (!projectId) throw new Error('Open a cohort to formulate campaign messaging')
  const [accountName, campaign] = await Promise.all([
    apiPost('/lookups/account-name', { accountId }),
    getCampaignForProjectAccount(projectId, accountId),
  ])
  return {
    account_name: accountName || '',
    goal: campaign.goal || '',
    messaging_content:
      campaign.messagingContent && typeof campaign.messagingContent === 'object'
        ? campaign.messagingContent
        : {},
    campaign_sequence: campaign.campaignSequence || null,
    sequence_selection: campaign.sequenceSelection || null,
    campaign,
  }
}

/** Formulate messaging from goal + account/facility signals (per department or account-level). */
export async function formulateMessaging(accountId, { projectId } = {}) {
  const row = await loadAccountCampaignContext(accountId, projectId)
  const goal = String(row.goal || '').trim()
  if (!goal) throw new Error('Add a campaign goal before formulating messaging')

  const plan = await getTeamPlanContext()
  const [accountSignals, facilityGroups] = await Promise.all([
    listAccountLevelSignals(accountId),
    listFacilityLevelSignals(accountId, { inCohortOnly: true, projectId }),
  ])
  const messaging = await apiJob('/campaign-ai/formulate-messaging', {
    accountName: row.account_name,
    goal,
    accountSignals,
    facilitySignals: facilityGroups.flatMap((g) => g.rows || []),
    byDepartment: isDepartmentMessagingFormulationEnabled() && hasCampaignDepartmentPicker(plan),
  })

  await setMessagingContent(projectId, accountId, messaging, { knownCampaign: row.campaign })
  return messaging
}

/**
 * Create sequences for all department × seniority pairs from messaging_content
 * (or one account-level sequence on plans without the department picker).
 */
export async function createAllCampaigns(accountId, { sequenceSelection, projectId } = {}) {
  const row = await loadAccountCampaignContext(accountId, projectId)
  const messaging = row.messaging_content && typeof row.messaging_content === 'object' ? row.messaging_content : {}
  const plan = await getTeamPlanContext()
  const accountLevel =
    !isDepartmentMessagingFormulationEnabled() ||
    !hasCampaignDepartmentPicker(plan) ||
    isAccountLevelMessagingContent(messaging)

  const people = projectId ? await listProjectPeople(projectId, accountId) : []
  if (!people.length && projectId) {
    throw new Error('Add targeted people to this cohort before creating campaigns')
  }
  const sellerName = await getOrgCompanyNameForActiveTeam()

  const result = await apiJob('/campaign-ai/create-sequences', {
    accountName: row.account_name,
    goal: row.goal,
    sellerName,
    messaging,
    people,
    sequenceSelection: sequenceSelection ?? row.sequence_selection,
    accountLevel,
    existingSequence: row.campaign_sequence,
  })

  await setCampaignSequenceBundle(projectId, accountId, result.bundle, { knownCampaign: row.campaign })
  return { campaigns: result.campaigns, pairs: result.pairs }
}

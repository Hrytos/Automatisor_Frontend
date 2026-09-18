import { getCampaignForProjectAccount, patchCampaignForProjectAccount } from './campaigns.js'

export async function getMessagingContent(projectId, accountId) {
  if (!projectId || !accountId) return {}
  const campaign = await getCampaignForProjectAccount(projectId, accountId)
  return campaign.messagingContent && typeof campaign.messagingContent === 'object'
    ? campaign.messagingContent
    : {}
}

export async function setMessagingContent(projectId, accountId, messagingContent) {
  await patchCampaignForProjectAccount(projectId, accountId, { messaging_content: messagingContent })
}

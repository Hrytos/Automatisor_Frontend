import { getCampaignForProject, patchCampaignForProject } from './campaigns.js'

// Returns an object keyed by department, e.g. { Fulfillment: { insights, strategy, recommendations }, ... }
export async function getMessagingContent(projectId) {
  if (!projectId) return {}
  const campaign = await getCampaignForProject(projectId)
  return campaign.messagingContent && typeof campaign.messagingContent === 'object'
    ? campaign.messagingContent
    : {}
}

export async function setMessagingContent(projectId, messagingContent) {
  await patchCampaignForProject(projectId, { messaging_content: messagingContent })
}

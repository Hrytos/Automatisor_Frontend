import { apiPost } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'

/** Campaign email through Nylas (backend /campaign-mail/*). Errors keep `missingEmails`. */
async function call(path, body) {
  const teamId = await getTeamId()
  try {
    return await apiPost(path, { teamId, ...body })
  } catch (err) {
    const missing = err?.body?.missingEmails
    if (Array.isArray(missing)) err.missingEmails = missing
    throw err
  }
}

export function launchCampaignMail({ projectId, accountId }) {
  return call('/campaign-mail/launch', { projectId, accountId })
}

export function enrollNewCampaignTargets({ projectId, accountId }) {
  return call('/campaign-mail/enroll-new', { projectId, accountId })
}

export function saveOutreachEmail({ teamContactId, email }) {
  return call('/campaign-mail/save-outreach', { teamContactId, email })
}

export function stopCampaignMail({ projectId, accountId }) {
  return call('/campaign-mail/stop', { projectId, accountId })
}

/** Stop the remaining sequence emails for one person. */
export function stopEnrollmentMail({ enrollmentId }) {
  return call('/campaign-mail/stop-enrollment', { enrollmentId })
}

export function getCampaignThread({ projectId, accountId }) {
  return call('/campaign-mail/thread', { projectId, accountId })
}

export function replyToCampaignThread({ enrollmentId, body }) {
  return call('/campaign-mail/reply', { enrollmentId, body })
}

export function getCampaignSequenceState({ projectId, accountId }) {
  return call('/campaign-mail/sequence-state', { projectId, accountId })
}

export function patchCampaignPendingStep({ projectId, accountId, stepIndex, subject, body }) {
  return call('/campaign-mail/patch-step', { projectId, accountId, stepIndex, subject, body })
}

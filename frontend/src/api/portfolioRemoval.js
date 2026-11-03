import { apiPost } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'
import { notifyPortfolioChanged } from '../lib/portfolioEvents.js'
import { CHAT_ACTIVITY_EVENT } from './abmChat.js'
import { refreshTeamPlanContext } from '../plans/resolveTeamPlan.js'
import { backfillQueuedPortfolioProcessing } from '../plans/backfillProcessing.js'
import { clearRecentProspectCampaign } from '../lib/recentProspectCampaign.js'

function announceChatsChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHAT_ACTIVITY_EVENT))
}

/** Local tidy-up after the backend removed rows: forget deleted campaigns, refresh chat lists. */
function afterRemoval(teamId, result) {
  for (const projectId of result?.deletedProjectIds || []) {
    clearRecentProspectCampaign(teamId, projectId)
  }
  if (result?.chatsDeleted) announceChatsChanged()
}

/**
 * Recompute FIFO slots from the links that remain, then start research for rows
 * that just became eligible (a deleted processed facility frees the next queued one).
 */
async function releaseFreedProcessingSlots() {
  const plan = await refreshTeamPlanContext()
  let backfill = null
  try {
    backfill = await backfillQueuedPortfolioProcessing(plan?.teamId)
  } catch (err) {
    console.error('[portfolio] Failed to start queued research after removal', err)
  }
  notifyPortfolioChanged()
  return { plan, backfill }
}

/**
 * Remove one facility from this team's portfolio.
 * Slots are the oldest remaining facilities, so deleting one that held a slot
 * makes the next queued facility eligible and starts it when its account is eligible too.
 */
export async function removeFacilityFromPortfolio(accountId, siteId) {
  const aid = String(accountId || '').trim()
  const raw = String(siteId || '').trim()
  const sid = raw.includes(':') ? raw.slice(raw.lastIndexOf(':') + 1).trim() : raw
  if (!aid || !sid) throw new Error('accountId and siteId are required')

  const teamId = await getTeamId()
  const removal = await apiPost('/portfolio/remove-facility', { teamId, accountId: aid, siteId: sid })
  afterRemoval(teamId, removal)
  const result = await releaseFreedProcessingSlots()
  if (removal?.profileError) throw new Error(removal.profileError)
  return result
}

/**
 * Remove an account and every facility on it.
 * That frees both the account slot and any facility slots those sites held,
 * then starts whatever is next in each queue.
 */
export async function removeAccountFromPortfolio(accountId) {
  const aid = String(accountId || '').trim()
  if (!aid) throw new Error('accountId is required')

  const teamId = await getTeamId()
  const removal = await apiPost('/portfolio/remove-account', { teamId, accountId: aid })
  afterRemoval(teamId, removal)
  const result = await releaseFreedProcessingSlots()
  if (removal?.profileError) throw new Error(removal.profileError)
  return result
}

export function removalFollowUp(backfill, kind) {
  const started = (backfill?.accounts || 0) + (backfill?.sites || 0) > 0
  const noun = kind === 'account' ? 'Account' : 'Facility'
  if (backfill?.skipped === 'rate_limited') {
    return `${noun} removed. Queued research will start when processing resumes.`
  }
  if (started) return `${noun} removed. Queued research is starting.`
  return `${noun} removed from your portfolio.`
}

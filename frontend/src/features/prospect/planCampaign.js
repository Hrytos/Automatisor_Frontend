import { canAddMore } from '../../plans/mergeEntitlements.js'
import { CAMPAIGN_OUTBOUND_LAUNCH_ENABLED } from './config.js'
/** Shown when the user tries to link more accounts than their plan allows per campaign. */
export const CAMPAIGN_MULTI_ACCOUNT_PLAN_MESSAGE =
  'Upgrade your plan to add more accounts to a campaign.'

/** null = unlimited accounts per campaign project */
export function getCampaignAccountsPerProjectLimit(planContext) {
  const raw = planContext?.limits?.campaign_accounts_per_project
  if (raw != null) {
    const n = Number(raw)
    if (Number.isFinite(n)) return n
  }
  const planId = planContext?.planId
  if (planId === 'trial' || planId === 'starter') return 1
  return null
}

export function hasCampaignDepartmentPicker(planContext) {
  return Boolean(planContext?.features?.campaign_department_picker)
}

/** Outbound launch (email automation integration). */
export function hasCampaignLaunch(planContext) {
  if (!CAMPAIGN_OUTBOUND_LAUNCH_ENABLED) return false
  return Boolean(planContext?.features?.integrations?.email_automation)
}

export function isCampaignLaunchIntegrationReady() {
  return CAMPAIGN_OUTBOUND_LAUNCH_ENABLED
}

/** `multiple` when the plan allows more than one account per campaign project. */
export function getCampaignAccountSelectMode(planContext) {
  const limit = getCampaignAccountsPerProjectLimit(planContext)
  if (limit == null || limit > 1) return 'multiple'
  return undefined
}

export function formatCampaignAccountCapMessage(planContext) {
  const limit = getCampaignAccountsPerProjectLimit(planContext)
  if (limit == null) return null
  if (limit === 1) return CAMPAIGN_MULTI_ACCOUNT_PLAN_MESSAGE
  const planName = planContext?.planName || 'your plan'
  return `Your ${planName} plan allows up to ${limit} accounts per campaign.`
}

export function assertCampaignAccountLinksAllowed(planContext, { currentLinked = 0, addCount = 0 } = {}) {
  const limit = getCampaignAccountsPerProjectLimit(planContext)
  if (limit == null) return
  const add = Number(addCount) || 0
  if (add <= 0) return
  if (add > 1 && limit === 1) {
    throw new Error(CAMPAIGN_MULTI_ACCOUNT_PLAN_MESSAGE)
  }
  if (!canLinkAccountsToCampaign(planContext, currentLinked, add)) {
    throw new Error(CAMPAIGN_MULTI_ACCOUNT_PLAN_MESSAGE)
  }
}

export function canLinkAccountsToCampaign(planContext, currentLinkedCount, addCount) {
  const limit = getCampaignAccountsPerProjectLimit(planContext)
  if (limit == null) return true
  return canAddMore(currentLinkedCount, addCount, limit)
}

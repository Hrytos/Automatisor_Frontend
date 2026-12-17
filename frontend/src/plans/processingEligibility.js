import { apiPost } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'
import {
  buildProcessingEligibilityFromLinks,
  isAccountEligibleForProcessing,
  isSiteEligibleForProcessing,
} from './processingSlots.js'
import { getSeedPortfolioIdSets, isSeedSite } from './seedPortfolio.js'

export {
  buildProcessingEligibilityFromLinks,
  isAccountEligibleForProcessing,
  isSiteEligibleForProcessing,
}

/** FIFO slots computed by the backend; ids come back as arrays and become Sets here. */
export async function getTeamProcessingEligibility(teamId, _planContext) {
  const tid = teamId || (await getTeamId())
  const ctx = await apiPost('/plans/get-team-processing-eligibility', { teamId: tid })
  return {
    ...ctx,
    eligibleAccountIds: new Set(ctx?.eligibleAccountIds || []),
    eligibleSiteIds: new Set(ctx?.eligibleSiteIds || []),
    savedOnlySiteIds: new Set(ctx?.savedOnlySiteIds || []),
    savedOnlyAccountIds: new Set(ctx?.savedOnlyAccountIds || []),
    seed: getSeedPortfolioIdSets(),
  }
}

let cachedEligibility = null

export function clearProcessingEligibilityCache() {
  cachedEligibility = null
}

/** Cached per team for the page session — invalidated on portfolio adds. */
export async function loadProcessingEligibility({ teamId, planContext, refresh = false } = {}) {
  const tid = teamId || planContext?.teamId || (await getTeamId())
  if (!tid) {
    throw new Error('teamId is required for processing eligibility')
  }

  if (!refresh && cachedEligibility?.teamId === tid) {
    return cachedEligibility
  }

  let plan = planContext
  if (!plan) {
    const { getTeamPlanContext } = await import('./resolveTeamPlan.js')
    plan = await getTeamPlanContext(tid)
  }
  const eligibility = await getTeamProcessingEligibility(tid, plan)
  cachedEligibility = {
    teamId: tid,
    planId: plan.planId,
    limits: plan.limits,
    seed: getSeedPortfolioIdSets(),
    ...eligibility,
  }
  return cachedEligibility
}

export async function isAccountProcessingEligible(accountId, options = {}) {
  const ctx = await loadProcessingEligibility(options)
  if (!ctx.applyLimits) return true
  return isAccountEligibleForProcessing(accountId, ctx)
}

export async function isSiteProcessingEligible(siteId, options = {}) {
  const ctx = await loadProcessingEligibility(options)
  if (!ctx.applyLimits) return true
  return isSiteEligibleForProcessing(siteId, ctx)
}

export {
  isFacilityProcessingEligible,
  isFacilityPlanQueued,
  processingGateFromPlanContext,
} from './processingSlots.js'

/**
 * Catalog panel UI — whether Request is shown.
 * Portfolio adds are unlimited; block Request only when the site is already linked
 * and waiting on a processing slot.
 */
export function siteCatalogRequestGate(accountId, siteId, ctx, { inPortfolio = false } = {}) {
  const aid = String(accountId || '').trim()
  const sid = String(siteId || '').trim()
  if (!aid || !sid) return { allowed: false, reason: 'invalid' }

  if (!ctx.applyLimits) return { allowed: true }

  if (!inPortfolio) {
    return { allowed: true }
  }

  // Only saved (heart), never requested: it holds no slot yet, so the slot checks below
  // always say no. Requesting it is what asks for a slot: requestSiteResearch records the
  // request and queues it when the plan is full.
  if (ctx.savedOnlySiteIds?.has(sid)) {
    return { allowed: true }
  }

  if (isSeedSite(sid, ctx.seed)) {
    return { allowed: true }
  }

  if (!isAccountEligibleForProcessing(aid, ctx)) {
    return { allowed: false, reason: 'account_queued' }
  }

  if (isSiteEligibleForProcessing(sid, ctx)) {
    return { allowed: true }
  }

  return { allowed: false, reason: 'site_queued' }
}

/** Whether FIFO plan slots allow starting research for a linked site. */
export function canProcessSiteResearch(accountId, siteId, ctx) {
  if (!ctx?.applyLimits) return { allowed: true }

  const aid = String(accountId || '').trim()
  const sid = String(siteId || '').trim()
  if (!aid || !sid) return { allowed: false, reason: 'invalid' }

  if (isSeedSite(sid, ctx.seed)) {
    return { allowed: true }
  }

  if (!isAccountEligibleForProcessing(aid, ctx)) {
    return { allowed: false, reason: 'account_queued' }
  }

  if (!isSiteEligibleForProcessing(sid, ctx)) {
    return { allowed: false, reason: 'site_queued' }
  }

  return { allowed: true }
}

export async function loadCanProcessSiteResearch(accountId, siteId, options = {}) {
  const ctx = await loadProcessingEligibility(options)
  return canProcessSiteResearch(accountId, siteId, ctx)
}

/** @deprecated Use siteCatalogRequestGate or canProcessSiteResearch */
export function siteResearchRequestGate(accountId, siteId, ctx, { linkedSiteIds = null, inPortfolio } = {}) {
  const sid = String(siteId || '').trim()
  const linked = inPortfolio ?? linkedSiteIds?.has(sid) ?? false
  return siteCatalogRequestGate(accountId, siteId, ctx, { inPortfolio: linked })
}

/** @deprecated Use loadCanProcessSiteResearch */
export async function canRequestSiteResearch(accountId, siteId, options = {}) {
  return loadCanProcessSiteResearch(accountId, siteId, options)
}

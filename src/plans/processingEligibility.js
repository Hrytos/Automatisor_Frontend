import { getCurrentAbmUser } from '../lib/abmUser.js'
import { getTeamId } from '../lib/teamId.js'
import { loadTeamPortfolioLinks } from './portfolioLinks.js'
import { supabase } from '../lib/supabaseClient.js'
import {
  buildProcessingEligibilityFromLinks,
  isAccountEligibleForProcessing,
  isSiteEligibleForProcessing,
} from './processingSlots.js'
import { getSeedPortfolioIdSets, isSeedSite } from './seedPortfolio.js'

async function shouldApplyProcessingLimits() {
  const user = await getCurrentAbmUser()
  return Boolean(user?.onboarding_complete)
}

export {
  buildProcessingEligibilityFromLinks,
  isAccountEligibleForProcessing,
  isSiteEligibleForProcessing,
}

export async function getTeamProcessingEligibility(teamId, planContext) {
  const applyLimits = await shouldApplyProcessingLimits()
  return buildProcessingEligibilityFromLinks({
    limits: planContext?.limits || {},
    links: await loadTeamPortfolioLinks(teamId),
    applyLimits,
  })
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
 * Pure gate for catalog Request — pass linkedSiteIds when batch-loading the panel.
 */
export function siteResearchRequestGate(accountId, siteId, ctx, { linkedSiteIds = null } = {}) {
  if (!ctx.applyLimits) return { allowed: true }

  const aid = String(accountId || '').trim()
  const sid = String(siteId || '').trim()
  if (!aid || !sid) return { allowed: false, reason: 'invalid' }

  if (!isAccountEligibleForProcessing(aid, ctx)) {
    return { allowed: false, reason: 'account_queued' }
  }

  if (isSeedSite(sid, ctx.seed)) {
    return { allowed: true }
  }

  if (isSiteEligibleForProcessing(sid, ctx)) {
    return { allowed: true }
  }

  const siteLimit = ctx.limits?.user_facilities
  if (siteLimit == null || !Number.isFinite(Number(siteLimit))) {
    return { allowed: true }
  }

  if (linkedSiteIds?.has(sid)) {
    return { allowed: false, reason: 'site_queued' }
  }

  const userSiteCount = ctx.usage?.user_facilities ?? 0
  if (userSiteCount >= Number(siteLimit)) {
    return { allowed: false, reason: 'site_cap' }
  }

  return { allowed: true }
}

/**
 * Whether the team may request research for a platform site (panel Request action).
 * Promotes into automatisor_team_site when allowed — checks account + site FIFO caps.
 */
export async function canRequestSiteResearch(accountId, siteId, options = {}) {
  const ctx = await loadProcessingEligibility(options)
  const preGate = siteResearchRequestGate(accountId, siteId, ctx)
  if (
    preGate.allowed ||
    preGate.reason === 'account_queued' ||
    preGate.reason === 'invalid'
  ) {
    return preGate
  }

  const siteLimit = ctx.limits?.user_facilities
  if (siteLimit == null || !Number.isFinite(Number(siteLimit))) {
    return preGate
  }

  const sid = String(siteId || '').trim()
  const tid = ctx.teamId || options.teamId || (await getTeamId())
  const { data: existingLink } = await supabase
    .from('automatisor_team_site')
    .select('id')
    .eq('team_id', tid)
    .eq('site_id', sid)
    .maybeSingle()

  const linkedSiteIds = existingLink ? new Set([sid]) : new Set()
  return siteResearchRequestGate(accountId, siteId, ctx, { linkedSiteIds })
}

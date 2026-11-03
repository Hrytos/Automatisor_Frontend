import { getSeedPortfolioIdSets, isSeedAccount, isSeedSite } from './seedPortfolio.js'

/** Sort portfolio link rows oldest-first (FIFO processing slots). */
export function sortLinksByFifo(links) {
  return [...(links || [])].sort((a, b) => {
    const ta = new Date(a.created_at || 0).getTime()
    const tb = new Date(b.created_at || 0).getTime()
    if (ta !== tb) return ta - tb
    return String(a.id ?? '').localeCompare(String(b.id ?? ''))
  })
}

/**
 * First N user-added resource ids eligible for processing.
 * null limit → all user-added links are eligible.
 */
export function computeEligibleIds(userAddedLinks, limit) {
  const sorted = sortLinksByFifo(userAddedLinks)
  if (limit == null || !Number.isFinite(Number(limit))) {
    return new Set(sorted.map((row) => String(row.resourceId)))
  }
  return new Set(
    sorted.slice(0, Math.max(0, Number(limit))).map((row) => String(row.resourceId)),
  )
}

export function countQueued(userAddedCount, limit) {
  if (limit == null || !Number.isFinite(Number(limit))) return 0
  return Math.max(0, userAddedCount - Number(limit))
}

function toUserAddedAccountLinks(accounts, seedAccountIds) {
  return accounts
    .filter((row) => !seedAccountIds.has(row.accountId))
    .map((row) => ({
      resourceId: row.accountId,
      created_at: row.created_at,
      id: row.id,
    }))
}

function toUserAddedSiteLinks(sites, seedSiteIds) {
  return sites
    .filter((row) => !seedSiteIds.has(row.siteId))
    .map((row) => ({
      resourceId: row.siteId,
      created_at: row.created_at,
      id: row.id,
    }))
}

/** Pure FIFO slot computation from preloaded link rows. */
export function buildProcessingEligibilityFromLinks({
  limits = {},
  links,
  seed = getSeedPortfolioIdSets(),
  applyLimits = true,
} = {}) {
  const portfolioLinks = links || { accounts: [], sites: [] }
  const userAccountLinks = toUserAddedAccountLinks(portfolioLinks.accounts, seed.accountIds)
  const userSiteLinks = toUserAddedSiteLinks(portfolioLinks.sites, seed.siteIds)

  const accountLimit = applyLimits ? limits.user_accounts : null
  const siteLimit = applyLimits ? limits.user_facilities : null

  const eligibleAccountIds = computeEligibleIds(userAccountLinks, accountLimit)
  const eligibleSiteIds = computeEligibleIds(userSiteLinks, siteLimit)

  const userAccountCount = userAccountLinks.length
  const userSiteCount = userSiteLinks.length

  return {
    eligibleAccountIds,
    eligibleSiteIds,
    applyLimits,
    seed,
    usage: {
      user_accounts: userAccountCount,
      user_facilities: userSiteCount,
      processed_user_accounts: eligibleAccountIds.size,
      processed_user_facilities: eligibleSiteIds.size,
      queued_user_accounts: countQueued(userAccountCount, accountLimit),
      queued_user_facilities: countQueued(userSiteCount, siteLimit),
    },
  }
}

export function isAccountEligibleForProcessing(accountId, { seed, eligibleAccountIds } = {}) {
  const id = String(accountId || '').trim()
  if (!id) return false
  const seedSets = seed || getSeedPortfolioIdSets()
  if (isSeedAccount(id, seedSets)) return true
  return eligibleAccountIds?.has(id) ?? false
}

export function isSiteEligibleForProcessing(siteId, { seed, eligibleSiteIds } = {}) {
  const id = String(siteId || '').trim()
  if (!id) return false
  const seedSets = seed || getSeedPortfolioIdSets()
  if (isSeedSite(id, seedSets)) return true
  return eligibleSiteIds?.has(id) ?? false
}

/** Both account + site FIFO slots must be active for facility-level AI work (ICP, etc.). */
export function isFacilityProcessingEligible(accountId, siteId, ctx) {
  if (!ctx?.applyLimits) return true
  const aid = String(accountId || '').trim()
  const sid = String(siteId || '').trim()
  if (!aid || !sid) return false
  return (
    isAccountEligibleForProcessing(aid, ctx) && isSiteEligibleForProcessing(sid, ctx)
  )
}

/** Normalize site id from facility row key (`accountId:siteId`) or bare site uuid. */
export function normalizeFacilitySiteId(siteIdOrKey) {
  const raw = String(siteIdOrKey || '').trim()
  if (!raw) return ''
  const colon = raw.lastIndexOf(':')
  return colon >= 0 ? raw.slice(colon + 1).trim() : raw
}

/** True when plan limits block processing for this portfolio facility row. */
export function isFacilityPlanQueued(accountId, siteId, ctx) {
  if (!ctx?.applyLimits) return false
  const aid = String(accountId || '').trim()
  const sid = normalizeFacilitySiteId(siteId)
  if (aid && !isAccountEligibleForProcessing(aid, ctx)) return true
  if (sid && !isSiteEligibleForProcessing(sid, ctx)) return true
  return false
}

/** Build a synchronous processing gate from getTeamPlanContext().processing. */
export function processingGateFromPlanContext(planContext, { onboardingComplete = true } = {}) {
  const seed = getSeedPortfolioIdSets()
  if (!onboardingComplete || !planContext?.processing?.applyLimits) {
    return { applyLimits: false, eligibleAccountIds: new Set(), eligibleSiteIds: new Set(), seed }
  }
  return {
    applyLimits: true,
    eligibleAccountIds: new Set(planContext.processing.eligibleAccountIds || []),
    eligibleSiteIds: new Set(planContext.processing.eligibleSiteIds || []),
    seed,
  }
}

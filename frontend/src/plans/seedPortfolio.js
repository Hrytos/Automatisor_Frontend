import defaultPortfolio from '../config/defaultApprovalPortfolio.json' with { type: 'json' }

/** Demo portfolio IDs from src/config/defaultApprovalPortfolio.json — excluded from quotas. */
export function getSeedPortfolioIdSets() {
  const accountIds = new Set()
  const siteIds = new Set()
  for (const entry of defaultPortfolio.accounts || []) {
    const accountId = String(entry?.accountId || '').trim()
    if (accountId) accountIds.add(accountId)
    for (const siteId of entry?.siteIds || []) {
      const normalized = String(siteId || '').trim()
      if (normalized) siteIds.add(normalized)
    }
  }
  return { accountIds, siteIds }
}

export function isSeedAccount(accountId, seed = getSeedPortfolioIdSets()) {
  return seed.accountIds.has(String(accountId || '').trim())
}

export function isSeedSite(siteId, seed = getSeedPortfolioIdSets()) {
  return seed.siteIds.has(String(siteId || '').trim())
}

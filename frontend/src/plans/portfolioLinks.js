import { apiPost } from '../lib/apiClient.js'

/**
 * Team portfolio link rows ordered for FIFO processing slots.
 * Requires created_at on link tables (see scripts/migrate_portfolio_link_created_at.sql).
 */
export async function loadTeamPortfolioLinks(teamId) {
  const tid = String(teamId || '').trim()
  if (!tid) {
    return { accounts: [], sites: [] }
  }
  return apiPost('/plans/load-team-portfolio-links', { teamId: tid })
}

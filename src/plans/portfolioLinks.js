import { supabase } from '../lib/supabaseClient.js'
import { selectAll } from '../lib/supabasePages.js'

const ACCOUNT_SELECT = 'account_id, created_at, id'
const SITE_SELECT = 'site_id, account_id, created_at, id'

/**
 * Team portfolio link rows ordered for FIFO processing slots.
 * Requires created_at on link tables (see scripts/migrate_portfolio_link_created_at.sql).
 */
export async function loadTeamPortfolioLinks(teamId) {
  const tid = String(teamId || '').trim()
  if (!tid) {
    return { accounts: [], sites: [] }
  }

  let accounts
  let sites
  try {
    ;[accounts, sites] = await Promise.all([
      selectAll(
        () =>
          supabase
            .from('automatisor_team_account')
            .select(ACCOUNT_SELECT)
            .eq('team_id', tid)
            .order('created_at', { ascending: true }),
        { orderColumn: 'id' },
      ),
      selectAll(
        () =>
          supabase
            .from('automatisor_team_site')
            .select(SITE_SELECT)
            .eq('team_id', tid)
            .order('created_at', { ascending: true }),
        { orderColumn: 'id' },
      ),
    ])
  } catch (error) {
    throw new Error(`Failed to load team portfolio links: ${error.message}`)
  }

  return {
    accounts: accounts.map((row) => ({
      accountId: String(row.account_id),
      created_at: row.created_at,
      id: row.id,
    })),
    sites: sites.map((row) => ({
      siteId: String(row.site_id),
      accountId: String(row.account_id),
      created_at: row.created_at,
      id: row.id,
    })),
  }
}

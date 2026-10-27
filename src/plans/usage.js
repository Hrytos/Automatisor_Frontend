import { supabase } from '../lib/supabaseClient.js'
import { getSeedPortfolioIdSets } from './seedPortfolio.js'
import { selectAll } from '../lib/supabasePages.js'

function countSolutions(solutionRaw) {
  if (!solutionRaw) return 1
  if (typeof solutionRaw === 'object' && !Array.isArray(solutionRaw)) {
    const rows = Array.isArray(solutionRaw.solutions) ? solutionRaw.solutions : []
    return rows.length || 1
  }
  try {
    const parsed = typeof solutionRaw === 'string' ? JSON.parse(solutionRaw) : solutionRaw
    if (parsed?.solutions?.length) return parsed.solutions.length
  } catch {
    return 1
  }
  return 1
}

/** Billable portfolio usage — seed demo IDs from config are excluded. */
export async function getTeamPlanUsage(teamId, { solutionRaw } = {}) {
  const { accountIds: seedAccounts, siteIds: seedSites } = getSeedPortfolioIdSets()

  let accountLinks
  let siteLinks
  try {
    ;[accountLinks, siteLinks] = await Promise.all([
      selectAll(
        () => supabase.from('automatisor_team_account').select('account_id').eq('team_id', teamId),
        { orderColumn: 'id' },
      ),
      selectAll(
        () => supabase.from('automatisor_team_site').select('site_id').eq('team_id', teamId),
        { orderColumn: 'id' },
      ),
    ])
  } catch (error) {
    throw new Error(`Failed to count team portfolio: ${error.message}`)
  }

  const user_accounts = accountLinks.filter(
    (row) => !seedAccounts.has(String(row.account_id)),
  ).length
  const user_facilities = siteLinks.filter(
    (row) => !seedSites.has(String(row.site_id)),
  ).length

  return {
    user_accounts,
    user_facilities,
    solutions: countSolutions(solutionRaw),
  }
}

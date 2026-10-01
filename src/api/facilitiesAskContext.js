import { supabase } from '../lib/supabaseClient.js'
import { formatFacilitiesResearch, selectFacilitiesResearch } from '../lib/facilitiesAskResearch.js'
import { listTeamResearchSiteMap } from './teamResearch.js'

export { formatFacilitiesResearch, selectFacilitiesResearch }

export async function getFacilitiesAskContext(userText = '') {
  const map = await listTeamResearchSiteMap()
  const rows = [...map.values()]
  const accountIds = [...new Set(rows.map((row) => row.account_id).filter(Boolean))]
  const names = new Map()

  if (accountIds.length) {
    const { data, error } = await supabase
      .from('accounts')
      .select('account_id, company_name')
      .in('account_id', accountIds)
    if (error) throw new Error(`Failed to load account names: ${error.message}`)
    for (const row of data || []) {
      const name = String(row.company_name || '').trim()
      if (name) names.set(row.account_id, name)
    }
  }

  return selectFacilitiesResearch(rows, names, userText)
}

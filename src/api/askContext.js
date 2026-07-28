import { supabase } from '../lib/supabaseClient.js'

const SCOPE_TO_COLUMN = {
  account: 'account_level_context',
  oconomowoc: 'site_level_context_oconomowoc',
  indianapolis: 'site_level_context_indianapolis',
}

/**
 * Reads the context pack for a given account + scope from ABM_poc.
 *
 * Each context column stores:
 *   { "high": <High Confidence context object>, "all": <All context object> }
 *
 * Returns { high, all } — either key may be null/empty if not yet populated.
 */
export async function getAskContext(accountId, scope) {
  const column = SCOPE_TO_COLUMN[scope]
  if (!column) throw new Error(`Unknown context scope: "${scope}". Expected account | oconomowoc | indianapolis.`)

  const { data, error } = await supabase
    .from('ABM_poc')
    .select(column)
    .eq('id', accountId)
    .single()

  if (error) throw new Error(`Failed to load context: ${error.message}`)

  const raw = data?.[column] ?? {}
  return {
    high: raw.high ?? raw.report_context_high ?? {},
    all: raw.all ?? raw.report_context_all ?? {},
  }
}

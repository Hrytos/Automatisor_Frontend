import { supabase } from '../lib/supabaseClient.js'
import { serializeContextTier, SCOPE_LABEL } from '../utils/contextSerialize.js'

const SCOPE_TO_COLUMN = {
  account: 'account_level_context',
  oconomowoc: 'site_level_context_oconomowoc',
  indianapolis: 'site_level_context_indianapolis',
}

const MESSAGING_SCOPES = ['account', 'oconomowoc', 'indianapolis']

function unpackContextColumn(raw) {
  const value = raw ?? {}
  return {
    high: value.high ?? value.report_context_high ?? {},
    all: value.all ?? value.report_context_all ?? {},
  }
}

function mergeTier(packs, tierKey) {
  return packs
    .map(({ scope, pack }) => {
      const label = SCOPE_LABEL[scope] ?? scope
      const body = serializeContextTier(pack[tierKey])
      return `### ${label}\n${body}`
    })
    .join('\n\n')
}

/**
 * Messaging Ask needs account + both site packs in one prompt, because
 * relevant signals / strategy are selected from all three.
 */
async function getMessagingAskContext(accountId) {
  const { data, error } = await supabase
    .from('ABM_poc')
    .select(
      'account_level_context, site_level_context_oconomowoc, site_level_context_indianapolis',
    )
    .eq('id', accountId)
    .single()

  if (error) throw new Error(`Failed to load messaging context: ${error.message}`)

  const packs = MESSAGING_SCOPES.map((scope) => ({
    scope,
    pack: unpackContextColumn(data?.[SCOPE_TO_COLUMN[scope]]),
  }))

  return {
    high: mergeTier(packs, 'high'),
    all: mergeTier(packs, 'all'),
    preSerialized: true,
  }
}

/**
 * Reads the context pack for a given account + scope from ABM_poc.
 *
 * Each context column stores:
 *   { "high": <High Confidence context object>, "all": <All context object> }
 *
 * scope "messaging" merges account + Oconomowoc + Indianapolis into
 * pre-serialized strings (high/all), marked with preSerialized: true.
 *
 * Returns { high, all } — either key may be null/empty if not yet populated.
 */
export async function getAskContext(accountId, scope) {
  if (scope === 'messaging') {
    return getMessagingAskContext(accountId)
  }

  const column = SCOPE_TO_COLUMN[scope]
  if (!column) {
    throw new Error(
      `Unknown context scope: "${scope}". Expected account | oconomowoc | indianapolis | messaging.`,
    )
  }

  const { data, error } = await supabase
    .from('ABM_poc')
    .select(column)
    .eq('id', accountId)
    .single()

  if (error) throw new Error(`Failed to load context: ${error.message}`)

  return unpackContextColumn(data?.[column])
}

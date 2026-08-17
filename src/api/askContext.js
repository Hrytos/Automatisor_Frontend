import { serializeContextTier, SCOPE_LABEL } from '../utils/contextSerialize.js'
import {
  getAccountLevelContextFromRows,
  getSiteLevelContextFromRows,
  isNonEmptyObject,
  listTeamResearch,
} from './teamResearch.js'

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
 * Reads the context pack for a given account + scope from
 * automatisor_account_research + automatisor_site_research (platform-level),
 * merged via teamResearch.js helpers.
 *
 * Each context column stores:
 *   { "high": <High Confidence context object>, "all": <All context object> }
 *
 * scope "messaging" merges account + Oconomowoc + Indianapolis into
 * pre-serialized strings (high/all), marked with preSerialized: true.
 */
export async function getAskContext(accountId, scope) {
  const rows = await listTeamResearch(accountId)

  if (scope === 'messaging') {
    const packs = MESSAGING_SCOPES.map((s) => {
      const raw =
        s === 'account'
          ? getAccountLevelContextFromRows(rows)
          : getSiteLevelContextFromRows(rows, s)
      return {
        scope: s,
        pack: unpackContextColumn(isNonEmptyObject(raw) ? raw : {}),
      }
    })
    return {
      high: mergeTier(packs, 'high'),
      all: mergeTier(packs, 'all'),
      preSerialized: true,
    }
  }

  if (scope === 'account') {
    return unpackContextColumn(getAccountLevelContextFromRows(rows) || {})
  }

  if (scope === 'oconomowoc' || scope === 'indianapolis') {
    return unpackContextColumn(getSiteLevelContextFromRows(rows, scope) || {})
  }

  // Facility-report Ask: scope may be a full site address (any researched facility).
  if (typeof scope === 'string' && scope.trim()) {
    return unpackContextColumn(getSiteLevelContextFromRows(rows, scope.trim()) || {})
  }

  throw new Error(
    `Unknown context scope: "${scope}". Expected account | oconomowoc | indianapolis | messaging | site address.`,
  )
}

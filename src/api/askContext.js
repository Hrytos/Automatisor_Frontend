import { supabase } from '../lib/supabaseClient.js'
import { getTeamId } from '../lib/teamId.js'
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

function siteContextOrEmpty(rows, siteScopeOrAddressOrSiteId) {
  const siteRaw = getSiteLevelContextFromRows(rows, siteScopeOrAddressOrSiteId)
  if (!isNonEmptyObject(siteRaw)) return unpackContextColumn({})
  return mergeAccountAndSiteContext(rows, siteScopeOrAddressOrSiteId)
}

function mergeAccountAndSiteContext(rows, siteScopeOrAddressOrSiteId) {
  const scoped = String(siteScopeOrAddressOrSiteId || '').trim()
  const accountRaw = getAccountLevelContextFromRows(rows)
  const siteRaw = getSiteLevelContextFromRows(rows, scoped)
  const accountPack = unpackContextColumn(isNonEmptyObject(accountRaw) ? accountRaw : {})
  const sitePack = unpackContextColumn(isNonEmptyObject(siteRaw) ? siteRaw : {})
  if (!isNonEmptyObject(accountRaw) && !isNonEmptyObject(siteRaw)) {
    return unpackContextColumn({})
  }
  if (!isNonEmptyObject(accountRaw)) return sitePack
  if (!isNonEmptyObject(siteRaw)) return accountPack
  const siteScopeLabel = SCOPE_LABEL[scoped] ?? scoped
  return {
    high: mergeTier(
      [
        { scope: 'account', pack: accountPack },
        { scope: siteScopeLabel, pack: sitePack },
      ],
      'high',
    ),
    all: mergeTier(
      [
        { scope: 'account', pack: accountPack },
        { scope: siteScopeLabel, pack: sitePack },
      ],
      'all',
    ),
    preSerialized: true,
  }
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
async function teamStillHasAccount(accountId) {
  const id = String(accountId || '').trim()
  if (!id) return false
  const teamId = await getTeamId()
  const { data, error } = await supabase
    .from('automatisor_team_account')
    .select('account_id')
    .eq('team_id', teamId)
    .eq('account_id', id)
    .maybeSingle()
  if (error) throw error
  return Boolean(data)
}

export async function getAskContext(accountId, scope) {
  if (!(await teamStillHasAccount(accountId))) return unpackContextColumn({})
  const rows = await listTeamResearch(accountId)

  // A caller without a site to scope to should still get an answer from account-level context
  // rather than a hard failure.
  if (scope == null || (typeof scope === 'string' && !scope.trim())) {
    console.warn('[askContext] No context scope given; using account-level context.')
    return unpackContextColumn(getAccountLevelContextFromRows(rows) || {})
  }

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
    return siteContextOrEmpty(rows, scope)
  }

  // Facility-report Ask: merge account + site context only while that site is still on the team.
  if (typeof scope === 'string' && scope.trim()) {
    return siteContextOrEmpty(rows, scope.trim())
  }

  throw new Error(
    `Unknown context scope: "${scope}". Expected account | oconomowoc | indianapolis | messaging | site address | site_id.`,
  )
}

import { supabase } from '../lib/supabaseClient.js'
import { getTeamId } from '../lib/teamId.js'
import { addressesMatch } from '../utils/addresses.js'

const TABLE = 'automatisor_customer_sites'

const SCOPE_SITE_ADDRESS = {
  oconomowoc: '1100 Valley Rd, Oconomowoc, WI 53066',
  indianapolis: '7551 W Morris St, Indianapolis, IN 46231',
}

function asList(raw, nestedKey) {
  if (Array.isArray(raw)) return raw
  if (raw && typeof raw === 'object' && Array.isArray(raw[nestedKey])) return raw[nestedKey]
  return []
}

function isNonEmptyObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0
}

function isNonEmptyList(value) {
  return Array.isArray(value)
    ? value.length > 0
    : asList(value, 'signals').length > 0 || asList(value, 'insights').length > 0
}

function addressFromSite(site) {
  if (!site) return ''
  return (
    site.full_address ||
    [site.street, site.city, site.state, site.zip].filter(Boolean).join(', ')
  )
}

const RESEARCH_SELECT =
  'customer_site_id, team_id, site_id, account_id, account_level_signals, facility_level_signals, account_level_insights, facility_level_insights, account_level_context, site_level_context, report_metadata'

async function hydrateSiteAddresses(rows) {
  const list = rows || []
  const siteIds = [...new Set(list.map((r) => r.site_id).filter(Boolean))]
  if (!siteIds.length) return list.map((r) => ({ ...r, site_address: '' }))

  const { data: sites, error } = await supabase
    .from('account_sites')
    .select('site_id, full_address, street, city, state, zip')
    .in('site_id', siteIds)
  if (error) throw error

  const byId = new Map((sites || []).map((s) => [s.site_id, s]))
  return list.map((row) => ({
    ...row,
    site_address: addressFromSite(byId.get(row.site_id)),
  }))
}

/**
 * Research rows for this platform account in the active team.
 * Address comes from account_sites via site_id — not a column on this table.
 */
export async function listCustomerSiteResearch(accountId) {
  const teamId = await getTeamId()
  const { data, error } = await supabase
    .from(TABLE)
    .select(RESEARCH_SELECT)
    .eq('team_id', teamId)
    .eq('account_id', accountId)

  if (error) throw error
  return hydrateSiteAddresses(data || [])
}

export function findResearchRowBySiteId(rows, siteId) {
  if (!siteId || !rows?.length) return null
  return rows.find((row) => row.site_id && String(row.site_id) === String(siteId)) || null
}

export function findResearchRowByAddress(rows, address) {
  if (!address || !rows?.length) return null
  return rows.find((row) => row.site_address && addressesMatch(address, row.site_address)) || null
}

export function findResearchRow(rows, { siteId, address } = {}) {
  return findResearchRowBySiteId(rows, siteId) || findResearchRowByAddress(rows, address)
}

export function findResearchRowByScope(rows, scope) {
  const address = SCOPE_SITE_ADDRESS[scope]
  if (!address) return null
  return findResearchRowByAddress(rows, address)
}

/** Account-level payload — any site row for the account (duplicated by design). */
export function pickAccountLevelResearch(rows) {
  if (!rows?.length) return null
  return (
    rows.find(
      (row) =>
        isNonEmptyList(row.account_level_signals) ||
        isNonEmptyList(row.account_level_insights) ||
        isNonEmptyObject(row.account_level_context),
    ) || rows[0]
  )
}

export function getAccountLevelSignalsFromRows(rows) {
  const row = pickAccountLevelResearch(rows)
  return row ? asList(row.account_level_signals, 'signals') : []
}

export function getAccountLevelInsightsFromRows(rows) {
  const row = pickAccountLevelResearch(rows)
  return row ? asList(row.account_level_insights, 'insights') : []
}

export function getAccountLevelContextFromRows(rows) {
  const row = pickAccountLevelResearch(rows)
  return row?.account_level_context || null
}

export function getFacilityLevelSignalRowsFromResearch(rows) {
  const out = []
  for (const row of rows || []) {
    const signals = asList(row.facility_level_signals, 'signals')
    for (const signal of signals) {
      out.push({
        ...signal,
        facility: signal.facility || row.site_address,
        siteId: row.site_id,
      })
    }
  }
  return out
}

export function getFacilityLevelInsightsFromResearch(rows) {
  const out = []
  for (const row of rows || []) {
    const insights = asList(row.facility_level_insights, 'insights')
    for (const insight of insights) {
      out.push({
        ...insight,
        facility: insight.facility || row.site_address,
        siteId: row.site_id,
      })
    }
  }
  return out
}

export function getSiteLevelContextFromRows(rows, scopeOrAddress) {
  const row = SCOPE_SITE_ADDRESS[scopeOrAddress]
    ? findResearchRowByScope(rows, scopeOrAddress)
    : findResearchRowByAddress(rows, scopeOrAddress)
  return row?.site_level_context || null
}

export function getReportMetadataFromRows(rows, address, siteId) {
  const row = findResearchRow(rows, { siteId, address })
  return isNonEmptyObject(row?.report_metadata) ? row.report_metadata : null
}

export function isFacilityResearchReady(researchRow) {
  if (!researchRow) return false
  return (
    isNonEmptyList(researchRow.facility_level_signals) && isNonEmptyObject(researchRow.site_level_context)
  )
}

export function isAddressResearchReady(researchRows, address, siteId) {
  return isFacilityResearchReady(findResearchRow(researchRows, { siteId, address }))
}

export async function ensureCustomerSiteResearchRow({
  abmAccountId,
  accountId,
  siteId,
  siteAddress,
}) {
  const teamId = await getTeamId()
  const platformAccountId = accountId || abmAccountId
  const resolvedSiteId = siteId || null
  if (!platformAccountId || !resolvedSiteId) return null

  const existingRows = await listCustomerSiteResearch(platformAccountId)
  const already =
    findResearchRowBySiteId(existingRows, resolvedSiteId) ||
    findResearchRowByAddress(existingRows, siteAddress)
  if (already) return already

  const sibling = pickAccountLevelResearch(existingRows)
  const row = {
    team_id: teamId,
    site_id: resolvedSiteId,
    account_id: platformAccountId,
    assigned_via: 'dev_added_site',
    account_level_signals: sibling?.account_level_signals || [],
    facility_level_signals: [],
    account_level_insights: sibling?.account_level_insights || [],
    facility_level_insights: [],
    account_level_context: sibling?.account_level_context || {},
    site_level_context: {},
    report_metadata: sibling?.report_metadata || {},
    updated_at: new Date().toISOString(),
  }

  const { data, error } = await supabase.from(TABLE).insert(row).select('*').single()
  if (error) throw error
  const [hydrated] = await hydrateSiteAddresses([data])
  return hydrated
}

export { asList, isNonEmptyObject, isNonEmptyList, SCOPE_SITE_ADDRESS }

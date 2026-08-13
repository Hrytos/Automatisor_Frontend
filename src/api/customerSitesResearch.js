import { supabase } from '../lib/supabaseClient.js'
import { getCustomerId } from '../lib/customerId.js'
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
  return Array.isArray(value) ? value.length > 0 : asList(value, 'signals').length > 0 || asList(value, 'insights').length > 0
}

const RESEARCH_SELECT =
  'customer_site_id, customer_id, site_address, abm_account_id, account_id, account_level_signals, facility_level_signals, account_level_insights, facility_level_insights, account_level_context, site_level_context, report_metadata'

/**
 * All ABM research rows for this platform account under the POC customer.
 * Prefers account_id; falls back to legacy abm_account_id if needed.
 */
export async function listCustomerSiteResearch(accountId, customerId = getCustomerId()) {
  const byPlatform = await supabase
    .from(TABLE)
    .select(RESEARCH_SELECT)
    .eq('customer_id', customerId)
    .eq('account_id', accountId)

  if (byPlatform.error) throw byPlatform.error
  if (byPlatform.data?.length) return byPlatform.data

  const byLegacy = await supabase
    .from(TABLE)
    .select(RESEARCH_SELECT)
    .eq('customer_id', customerId)
    .eq('abm_account_id', accountId)

  if (byLegacy.error) throw byLegacy.error
  return byLegacy.data || []
}

export function findResearchRowByAddress(rows, address) {
  if (!address || !rows?.length) return null
  return rows.find((row) => row.site_address && addressesMatch(address, row.site_address)) || null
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

/**
 * Flatten facility signals across site rows, stamping site_address as facility.
 */
export function getFacilityLevelSignalRowsFromResearch(rows) {
  const out = []
  for (const row of rows || []) {
    const signals = asList(row.facility_level_signals, 'signals')
    for (const signal of signals) {
      out.push({
        ...signal,
        facility: signal.facility || row.site_address,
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

export function getReportMetadataFromRows(rows, address) {
  const row = findResearchRowByAddress(rows, address)
  return isNonEmptyObject(row?.report_metadata) ? row.report_metadata : null
}

/** True when a customer_sites row has facility signals + site context (report metadata). */
export function isFacilityResearchReady(researchRow) {
  if (!researchRow) return false
  return (
    isNonEmptyList(researchRow.facility_level_signals) &&
    isNonEmptyObject(researchRow.site_level_context)
  )
}

export function isAddressResearchReady(researchRows, address) {
  return isFacilityResearchReady(findResearchRowByAddress(researchRows, address))
}

/**
 * Ensure a customer_sites research row exists for this ABM facility address.
 * Copies account-level research from a sibling site row when present.
 */
export async function ensureCustomerSiteResearchRow({
  abmAccountId,
  accountId,
  siteAddress,
  customerId = getCustomerId(),
}) {
  const platformAccountId = accountId || abmAccountId
  const address = String(siteAddress || '').trim()
  if (!platformAccountId || !address) return null

  const existingRows = await listCustomerSiteResearch(platformAccountId, customerId)
  const already = findResearchRowByAddress(existingRows, address)
  if (already) return already

  const sibling = pickAccountLevelResearch(existingRows)
  const row = {
    customer_id: customerId,
    site_id: null,
    account_id: platformAccountId,
    assigned_via: 'dev_added_site',
    site_address: address,
    abm_account_id: abmAccountId || platformAccountId,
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
  return data
}

export { asList, isNonEmptyObject, isNonEmptyList, SCOPE_SITE_ADDRESS }

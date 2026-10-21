import { supabase } from '../lib/supabaseClient.js'
import { getTeamId } from '../lib/teamId.js'
import { addressesMatch } from '../utils/addresses.js'
import {
  buildTeamSiteResearchBySiteId,
  flattenAccountResearchNested,
  hasAccountContext,
  hasFitmentVerdict,
  hasSiteContext,
  isFacilityPipelineComplete,
  mergeTeamSiteResearchRow,
  parseSolutionFit,
  resolvePreAssessmentStatus,
} from '../lib/facilityResearchState.js'
import {
  flattenSolutionKeyedList,
  normalizeSolutionKeyedList,
  solutionKeyedListHasItems,
} from '../lib/solutionKeyedData.js'
import { dedupeInsightRows } from '../lib/dedupeInsights.js'
import { accountSignalsInsightsNeedWork } from '../lib/signalsPairState.js'

export {
  buildTeamSiteResearchBySiteId,
  flattenAccountResearchNested,
  hasFitmentVerdict,
  mergeTeamSiteResearchRow,
  parseSolutionFit,
  resolvePreAssessmentStatus,
}

export const ACCOUNT_RESEARCH_TABLE = 'automatisor_account_research'
export const SITE_RESEARCH_TABLE = 'automatisor_site_research'
export const ACCOUNT_DATA_TABLE = 'automatisor_team_account_data'
export const SITE_DATA_TABLE = 'automatisor_team_site_data'

const SCOPE_SITE_ADDRESS = {
  oconomowoc: '1100 Valley Rd, Oconomowoc, WI 53066',
  indianapolis: '7551 W Morris St, Indianapolis, IN 46231',
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function looksLikeSiteId(value) {
  return UUID_RE.test(String(value || '').trim())
}

const ACCOUNT_BASE_SELECT = 'id, account_id, account_level_context, account_report, updated_at'
const SITE_BASE_SELECT = 'id, site_id, account_id, site_level_context, site_report, updated_at'

const ACCOUNT_DATA_SELECT =
  'id, team_id, account_id, account_research_id, account_level_signals, account_level_insights, notes, updated_at'

const SITE_DATA_SELECT =
  'id, team_id, site_id, account_id, site_research_id, facility_level_signals, facility_level_insights, solution_fit, notes, updated_at'

const SOLUTION_FIT_LABELS = new Set(['Yes', 'No', 'Maybe'])

const ACCOUNT_DATA_JOIN = `
  ${ACCOUNT_DATA_SELECT},
  ${ACCOUNT_RESEARCH_TABLE} ( ${ACCOUNT_BASE_SELECT} )
`

const SITE_DATA_JOIN = `
  ${SITE_DATA_SELECT},
  ${SITE_RESEARCH_TABLE} ( ${SITE_BASE_SELECT} )
`

function asList(raw, nestedKey) {
  if (Array.isArray(raw)) return raw
  if (raw && typeof raw === 'object' && Array.isArray(raw[nestedKey])) return raw[nestedKey]
  return []
}

function isNonEmptyObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0
}

function isNonEmptyList(value) {
  if (solutionKeyedListHasItems(value, { nestedKey: 'signals' })) return true
  if (solutionKeyedListHasItems(value, { nestedKey: 'insights' })) return true
  return Array.isArray(value) ? value.length > 0 : false
}

function isReportLeaf(node) {
  return isNonEmptyObject(node) && Object.prototype.hasOwnProperty.call(node, 'value')
}

function mergeScopedPayload(a, b) {
  if (!isNonEmptyObject(a) && !isNonEmptyObject(b)) return {}
  const out = { ...(isNonEmptyObject(a) ? a : {}) }
  if (!isNonEmptyObject(b)) return out
  for (const [key, value] of Object.entries(b)) {
    if (isNonEmptyObject(value) && isNonEmptyObject(out[key])) {
      out[key] = mergeScopedPayload(out[key], value)
    } else {
      out[key] = value
    }
  }
  return out
}

function mergeReportNodes(accountNode, siteNode) {
  if (siteNode == null) return accountNode ?? {}
  if (accountNode == null) return siteNode ?? {}

  if (isReportLeaf(accountNode) || isReportLeaf(siteNode)) {
    const accountLeaf = isReportLeaf(accountNode) ? accountNode : {}
    const siteLeaf = isReportLeaf(siteNode) ? siteNode : {}
    return {
      ...accountLeaf,
      ...siteLeaf,
      value: mergeScopedPayload(accountLeaf.value, siteLeaf.value),
      description: mergeScopedPayload(accountLeaf.description, siteLeaf.description),
    }
  }

  if (!isNonEmptyObject(accountNode) || !isNonEmptyObject(siteNode)) {
    return isNonEmptyObject(siteNode) ? siteNode : accountNode
  }

  const keys = new Set([...Object.keys(accountNode), ...Object.keys(siteNode)])
  const out = {}
  for (const key of keys) {
    out[key] = mergeReportNodes(accountNode[key], siteNode[key])
  }
  return out
}

/** Deep-merge account-scoped and site-scoped report parts for display / Ask. */
export function mergeReportMetadata(accountReport, siteReport) {
  const account = isNonEmptyObject(accountReport) ? accountReport : {}
  const site = isNonEmptyObject(siteReport) ? siteReport : {}
  if (!Object.keys(account).length && !Object.keys(site).length) return {}
  if (!Object.keys(account).length) return { ...site }
  if (!Object.keys(site).length) return { ...account }
  return mergeReportNodes(account, site)
}

function readSignalsOrInsights(raw, { solutionKey, solutionKeys, solutionLabels, nestedKey } = {}) {
  return flattenSolutionKeyedList(raw, { solutionKey, solutionKeys, solutionLabels, nestedKey })
}

function normalizeSignalsPayload(raw) {
  return normalizeSolutionKeyedList(raw, { nestedKey: 'signals' })
}

function unwrapAccountBase(dataRow) {
  const nested = dataRow?.[ACCOUNT_RESEARCH_TABLE]
  if (Array.isArray(nested)) return nested[0] || null
  return nested || null
}

function unwrapSiteBase(dataRow) {
  const nested = dataRow?.[SITE_RESEARCH_TABLE]
  if (Array.isArray(nested)) return nested[0] || null
  return nested || null
}

function flattenAccountRow(dataRow, baseRow) {
  const base = baseRow || unwrapAccountBase(dataRow)
  if (!dataRow && !base) return null
  return {
    id: dataRow?.id,
    account_research_id: base?.id || dataRow?.account_research_id,
    team_id: dataRow?.team_id,
    account_id: dataRow?.account_id || base?.account_id,
    account_level_signals: dataRow?.account_level_signals || {},
    account_level_insights: dataRow?.account_level_insights || {},
    account_level_context: base?.account_level_context || {},
    account_report: base?.account_report || {},
    notes: dataRow?.notes || '',
    updated_at: dataRow?.updated_at || base?.updated_at,
  }
}

function flattenSiteRow(dataRow, baseRow, siteAddress = '') {
  const base = baseRow || unwrapSiteBase(dataRow)
  if (!dataRow && !base) return null
  return {
    id: dataRow?.id,
    site_data_id: dataRow?.id,
    site_research_id: base?.id || dataRow?.site_research_id,
    team_id: dataRow?.team_id,
    site_id: dataRow?.site_id || base?.site_id,
    account_id: dataRow?.account_id || base?.account_id,
    site_address: siteAddress,
    facility_level_signals: dataRow?.facility_level_signals || {},
    facility_level_insights: dataRow?.facility_level_insights || {},
    solution_fit: dataRow?.solution_fit ?? null,
    site_level_context: base?.site_level_context || {},
    site_report: base?.site_report || {},
    notes: dataRow?.notes || '',
    updated_at: dataRow?.updated_at || base?.updated_at,
  }
}

function addressFromSite(site) {
  if (!site) return ''
  return (
    site.full_address ||
    [site.street, site.city, site.state, site.zip].filter(Boolean).join(', ')
  )
}

async function hydrateSiteAddresses(rows) {
  const list = rows || []
  const siteIds = [...new Set(list.map((r) => r.site_id).filter(Boolean))]
  if (!siteIds.length) return list.map((r) => ({ ...r, site_address: r.site_address || '' }))

  const { data: sites, error } = await supabase
    .from('account_sites')
    .select('site_id, full_address, street, city, state, zip')
    .in('site_id', siteIds)
  if (error) throw error

  const byId = new Map((sites || []).map((s) => [s.site_id, s]))
  return list.map((row) => ({
    ...row,
    site_address: row.site_address || addressFromSite(byId.get(row.site_id)),
  }))
}

function mergeResearchView(accountRow, siteRows) {
  const merged = (siteRows || []).map((site) => ({
    site_data_id: site.id,
    site_research_id: site.site_research_id,
    team_id: site.team_id,
    site_id: site.site_id,
    account_id: site.account_id,
    site_address: site.site_address || '',
    account_level_signals: accountRow?.account_level_signals || {},
    account_level_insights: accountRow?.account_level_insights || {},
    account_level_context: accountRow?.account_level_context || {},
    facility_level_signals: site.facility_level_signals || {},
    facility_level_insights: site.facility_level_insights || {},
    solution_fit: site.solution_fit ?? null,
    site_level_context: site.site_level_context || {},
    site_report: mergeReportMetadata(accountRow?.account_report, site.site_report),
    account_report: accountRow?.account_report || {},
    notes: site.notes || accountRow?.notes || '',
    updated_at: site.updated_at,
  }))
  if (merged.length) return merged
  if (!accountRow) return []
  return [
    {
      site_data_id: null,
      site_research_id: accountRow.account_research_id,
      team_id: accountRow.team_id,
      site_id: null,
      account_id: accountRow.account_id,
      site_address: '',
      account_level_signals: accountRow.account_level_signals || {},
      account_level_insights: accountRow.account_level_insights || {},
      account_level_context: accountRow.account_level_context || {},
      facility_level_signals: {},
      facility_level_insights: {},
      solution_fit: null,
      site_level_context: {},
      site_report: accountRow.account_report || {},
      account_report: accountRow.account_report || {},
      notes: accountRow.notes || '',
      updated_at: accountRow.updated_at,
    },
  ]
}

export async function getTeamAccountBaseResearch(accountId) {
  const { data, error } = await supabase
    .from(ACCOUNT_RESEARCH_TABLE)
    .select(ACCOUNT_BASE_SELECT)
    .eq('account_id', accountId)
    .maybeSingle()
  if (error) throw error
  return data
}

export async function getTeamAccountResearch(accountId, teamId) {
  const tid = teamId || (await getTeamId())
  const { data, error } = await supabase
    .from(ACCOUNT_DATA_TABLE)
    .select(ACCOUNT_DATA_JOIN)
    .eq('team_id', tid)
    .eq('account_id', accountId)
    .maybeSingle()
  if (error) throw error
  if (!data) {
    const base = await getTeamAccountBaseResearch(accountId)
    return flattenAccountRow(null, base)
  }
  return flattenAccountRow(data)
}

export async function listTeamSiteResearch(accountId, teamId) {
  const tid = teamId || (await getTeamId())
  const { data, error } = await supabase
    .from(SITE_DATA_TABLE)
    .select(SITE_DATA_JOIN)
    .eq('team_id', tid)
    .eq('account_id', accountId)
  if (error) throw error
  const rows = (data || []).map((row) => flattenSiteRow(row)).filter(Boolean)
  return hydrateSiteAddresses(rows)
}

export async function listTeamResearch(accountId, teamId) {
  const tid = teamId || (await getTeamId())
  const [accountRow, siteRows] = await Promise.all([
    getTeamAccountResearch(accountId, tid),
    listTeamSiteResearch(accountId, tid),
  ])
  return mergeResearchView(accountRow, siteRows)
}

/**
 * All team portfolio sites → merged research row keyed by site_id (one batch load for ICP, etc.).
 */
export async function listTeamResearchSiteMap(teamId) {
  const tid = teamId || (await getTeamId())
  const { data: links, error: linkErr } = await supabase
    .from('automatisor_team_site')
    .select('account_id, site_id')
    .eq('team_id', tid)
  if (linkErr) throw linkErr
  if (!links?.length) return new Map()

  const accountIds = [...new Set(links.map((l) => l.account_id).filter(Boolean))]
  const siteIds = [...new Set(links.map((l) => l.site_id).filter(Boolean))]
  if (!siteIds.length) return new Map()

  const accountRows = await Promise.all(accountIds.map((id) => getTeamAccountResearch(id, tid)))
  const accountById = new Map(accountIds.map((id, index) => [id, accountRows[index]]))

  const { data: siteDataRows, error: siteErr } = await supabase
    .from(SITE_DATA_TABLE)
    .select(SITE_DATA_JOIN)
    .eq('team_id', tid)
    .in('site_id', siteIds)
  if (siteErr) throw siteErr

  const flatSites = (siteDataRows || []).map((row) => flattenSiteRow(row)).filter(Boolean)
  const hydratedSites = await hydrateSiteAddresses(flatSites)
  const siteById = new Map(hydratedSites.map((row) => [String(row.site_id), row]))

  const map = new Map()
  for (const link of links) {
    const siteRow = siteById.get(String(link.site_id))
    if (!siteRow) continue
    const accountRow = accountById.get(link.account_id)
    const [merged] = mergeResearchView(accountRow, [siteRow])
    if (merged?.site_id) map.set(String(merged.site_id), merged)
  }
  return map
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

export function getAccountLevelSignalsFromRows(rows, options = {}) {
  const row = pickAccountLevelResearch(rows)
  if (!row) return []
  return readSignalsOrInsights(row.account_level_signals, { ...options, nestedKey: 'signals' })
}

export function getAccountLevelInsightsFromRows(rows, options = {}) {
  const row = pickAccountLevelResearch(rows)
  if (!row) return []
  return dedupeInsightRows(
    readSignalsOrInsights(row.account_level_insights, { ...options, nestedKey: 'insights' }),
  )
}

export function getAccountLevelContextFromRows(rows) {
  const row = pickAccountLevelResearch(rows)
  return row?.account_level_context || null
}

export function getFacilityLevelSignalRowsFromResearch(rows, options = {}) {
  const out = []
  for (const row of rows || []) {
    if (!row.site_id) continue
    const signals = readSignalsOrInsights(row.facility_level_signals, { ...options, nestedKey: 'signals' })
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

export function getFacilityLevelInsightsFromResearch(rows, options = {}) {
  const out = []
  for (const row of rows || []) {
    if (!row.site_id) continue
    const insights = readSignalsOrInsights(row.facility_level_insights, { ...options, nestedKey: 'insights' })
    const scoped = []
    for (const insight of insights) {
      scoped.push({
        ...insight,
        facility: insight.facility || row.site_address,
        siteId: row.site_id,
      })
    }
    out.push(...dedupeInsightRows(scoped))
  }
  return dedupeInsightRows(out)
}

export function signalTitlesFromRows(rows, field) {
  const nestedKey = field.includes('insight') ? 'insights' : 'signals'
  const seen = new Set()
  const out = []
  for (const row of rows || []) {
    for (const item of readSignalsOrInsights(row[field], { nestedKey })) {
      const title = String(item?.signal || item?.field || '').trim()
      if (!title || seen.has(title)) continue
      seen.add(title)
      out.push(title)
    }
  }
  return out
}

export function getSiteLevelContextFromRows(rows, scopeOrAddressOrSiteId) {
  const scoped = String(scopeOrAddressOrSiteId || '').trim()
  if (SCOPE_SITE_ADDRESS[scoped]) {
    return findResearchRowByScope(rows, scoped)?.site_level_context || null
  }
  const row = looksLikeSiteId(scoped)
    ? findResearchRowBySiteId(rows, scoped)
    : findResearchRowByAddress(rows, scoped)
  return row?.site_level_context || null
}

export function getFacilityReportMetadata(rows, address, siteId) {
  const row = findResearchRow(rows, { siteId, address })
  if (!row) return null
  const merged = mergeReportMetadata(row.account_report, row.site_report)
  return isNonEmptyObject(merged) ? merged : null
}

export function getSiteReportFromRows(rows, address, siteId) {
  return getFacilityReportMetadata(rows, address, siteId)
}

export { hasAccountContext, hasSiteContext, isFacilityPipelineComplete }

export function hasAccountSignals(researchRow) {
  return isNonEmptyList(researchRow?.account_level_signals)
}

export function hasAccountInsights(researchRow) {
  return isNonEmptyList(researchRow?.account_level_insights)
}

export function hasSiteSignals(researchRow) {
  if (!researchRow?.site_id) return false
  return isNonEmptyList(researchRow.facility_level_signals)
}

export function hasSiteInsights(researchRow) {
  if (!researchRow?.site_id) return false
  return isNonEmptyList(researchRow.facility_level_insights)
}

/** Account context + extracted account signals (independent of sites). */
export function needsAccountSignalExtraction(researchRow) {
  return hasAccountContext(researchRow) && accountSignalsInsightsNeedWork(researchRow)
}

/** ICP scoring eligibility — site + account context on the merged row.
 * ICP criteria are independent of the seller solution, so signals are not required. */
export function isIcpEligible(researchRow) {
  if (!researchRow?.site_id) return false
  return hasSiteContext(researchRow) && hasAccountContext(researchRow)
}

/** A Solution Fit verdict that carries a real model score (migrated labels do not). */
export function hasSolutionFitScore(researchRow) {
  return parseSolutionFit(researchRow?.solution_fit).score != null
}

/** Signals needed by solution-derived work (insights, Solution Fit). */
export function hasFacilitySignalCoverage(researchRow) {
  if (!researchRow?.site_id) return false
  return (
    hasSiteContext(researchRow) &&
    hasSiteSignals(researchRow) &&
    hasSiteInsights(researchRow) &&
    hasAccountSignals(researchRow)
  )
}

/** @deprecated Use isIcpEligible */
export function isIcpSiteEligible(researchRow) {
  return isIcpEligible(researchRow)
}

export function isFacilityResearchReady(researchRow) {
  return isFacilityPipelineComplete(researchRow)
}

/** Running → View when the research context pipeline completed. */
export function isFacilityPreAssessmentReady(researchRow) {
  return isFacilityPipelineComplete(researchRow)
}

export function isAddressResearchReady(researchRows, address, siteId) {
  return isFacilityResearchReady(findResearchRow(researchRows, { siteId, address }))
}

export function isAddressPreAssessmentReady(researchRows, address, siteId) {
  return isFacilityPreAssessmentReady(findResearchRow(researchRows, { siteId, address }))
}

async function ensureAccountBaseResearch(accountId) {
  const existing = await getTeamAccountBaseResearch(accountId)
  if (existing) return existing

  const row = {
    account_id: accountId,
    account_level_context: {},
    account_report: {},
    updated_at: new Date().toISOString(),
  }
  const { data, error } = await supabase
    .from(ACCOUNT_RESEARCH_TABLE)
    .insert(row)
    .select(ACCOUNT_BASE_SELECT)
    .single()
  if (error) throw error
  return data
}

async function ensureTeamAccountSolutionData(teamId, accountId, accountResearchId) {
  const { data: existing, error: findErr } = await supabase
    .from(ACCOUNT_DATA_TABLE)
    .select(ACCOUNT_DATA_SELECT)
    .eq('team_id', teamId)
    .eq('account_id', accountId)
    .maybeSingle()
  if (findErr) throw findErr
  if (existing) {
    if (!existing.account_research_id && accountResearchId) {
      await supabase
        .from(ACCOUNT_DATA_TABLE)
        .update({ account_research_id: accountResearchId })
        .eq('id', existing.id)
    }
    return existing
  }

  const row = {
    team_id: teamId,
    account_id: accountId,
    account_research_id: accountResearchId,
    account_level_signals: {},
    account_level_insights: {},
    notes: '',
    updated_at: new Date().toISOString(),
  }
  const { data, error } = await supabase.from(ACCOUNT_DATA_TABLE).insert(row).select(ACCOUNT_DATA_SELECT).single()
  if (error) throw error
  return data
}

async function ensureSiteBaseResearch(accountId, siteId) {
  const { data: existing, error } = await supabase
    .from(SITE_RESEARCH_TABLE)
    .select(SITE_BASE_SELECT)
    .eq('site_id', siteId)
    .maybeSingle()
  if (error) throw error
  if (existing) return existing

  const row = {
    site_id: siteId,
    account_id: accountId,
    site_level_context: {},
    site_report: {},
    updated_at: new Date().toISOString(),
  }
  const { data, error: insErr } = await supabase
    .from(SITE_RESEARCH_TABLE)
    .insert(row)
    .select(SITE_BASE_SELECT)
    .single()
  if (insErr) throw insErr
  return data
}

/** Ensure platform + team account research rows exist (no site required). */
export async function ensureTeamAccountResearchRow(accountId, teamId) {
  const tid = teamId || (await getTeamId())
  if (!accountId) return null
  const accountBase = await ensureAccountBaseResearch(accountId)
  await ensureTeamAccountSolutionData(tid, accountId, accountBase.id)
  return getTeamAccountResearch(accountId, tid)
}

export async function ensureTeamSiteResearchRow({ accountId, siteId, siteAddress }) {
  const teamId = await getTeamId()
  const platformAccountId = accountId
  const resolvedSiteId = siteId || null
  if (!platformAccountId || !resolvedSiteId) return null

  const accountBase = await ensureAccountBaseResearch(platformAccountId)
  await ensureTeamAccountSolutionData(teamId, platformAccountId, accountBase.id)

  const existingRows = await listTeamResearch(platformAccountId, teamId)
  const already =
    findResearchRowBySiteId(existingRows, resolvedSiteId) ||
    findResearchRowByAddress(existingRows, siteAddress)
  if (already?.site_id) return already

  const siteBase = await ensureSiteBaseResearch(platformAccountId, resolvedSiteId)

  const siteDataRow = {
    team_id: teamId,
    site_id: resolvedSiteId,
    account_id: platformAccountId,
    site_research_id: siteBase.id,
    facility_level_signals: {},
    facility_level_insights: {},
    solution_fit: null,
    notes: '',
    updated_at: new Date().toISOString(),
  }

  const { data, error } = await supabase.from(SITE_DATA_TABLE).insert(siteDataRow).select(SITE_DATA_SELECT).single()
  if (error) throw error

  const accountRow = await getTeamAccountResearch(platformAccountId, teamId)
  const flatSite = flattenSiteRow(data, siteBase)
  const [hydrated] = await hydrateSiteAddresses([flatSite])
  return mergeResearchView(accountRow, [hydrated])[0]
}

export async function saveTeamAccountSignals(accountId, accountLevelSignals, teamId) {
  const tid = teamId || (await getTeamId())
  const { error } = await supabase
    .from(ACCOUNT_DATA_TABLE)
    .update({
      account_level_signals: normalizeSignalsPayload(accountLevelSignals),
      updated_at: new Date().toISOString(),
    })
    .eq('team_id', tid)
    .eq('account_id', accountId)
  if (error) throw error
}

export async function saveTeamAccountSignalsAndInsights(
  accountId,
  accountLevelSignals,
  accountLevelInsights,
  teamId,
) {
  const tid = teamId || (await getTeamId())
  const { error } = await supabase
    .from(ACCOUNT_DATA_TABLE)
    .update({
      account_level_signals: normalizeSignalsPayload(accountLevelSignals),
      account_level_insights: accountLevelInsights,
      updated_at: new Date().toISOString(),
    })
    .eq('team_id', tid)
    .eq('account_id', accountId)
  if (error) throw error
}

export async function saveTeamAccountInsights(accountId, accountLevelInsights, teamId) {
  const tid = teamId || (await getTeamId())
  const { error } = await supabase
    .from(ACCOUNT_DATA_TABLE)
    .update({
      account_level_insights: accountLevelInsights,
      updated_at: new Date().toISOString(),
    })
    .eq('team_id', tid)
    .eq('account_id', accountId)
  if (error) throw error
}

export async function saveTeamSiteSignals(accountId, siteId, facilityLevelSignals, teamId) {
  const tid = teamId || (await getTeamId())
  const { error } = await supabase
    .from(SITE_DATA_TABLE)
    .update({
      facility_level_signals: normalizeSignalsPayload(facilityLevelSignals),
      updated_at: new Date().toISOString(),
    })
    .eq('team_id', tid)
    .eq('account_id', accountId)
    .eq('site_id', siteId)
  if (error) throw error
}

export async function saveTeamSiteSignalsAndInsights(
  accountId,
  siteId,
  facilityLevelSignals,
  facilityLevelInsights,
  teamId,
) {
  const tid = teamId || (await getTeamId())
  const { error } = await supabase
    .from(SITE_DATA_TABLE)
    .update({
      facility_level_signals: normalizeSignalsPayload(facilityLevelSignals),
      facility_level_insights: facilityLevelInsights,
      updated_at: new Date().toISOString(),
    })
    .eq('team_id', tid)
    .eq('account_id', accountId)
    .eq('site_id', siteId)
  if (error) throw error
}

export async function saveTeamSiteInsights(accountId, siteId, facilityLevelInsights, teamId) {
  const tid = teamId || (await getTeamId())
  const { error } = await supabase
    .from(SITE_DATA_TABLE)
    .update({
      facility_level_insights: facilityLevelInsights,
      updated_at: new Date().toISOString(),
    })
    .eq('team_id', tid)
    .eq('account_id', accountId)
    .eq('site_id', siteId)
  if (error) throw error
}

export async function saveTeamSiteSolutionFit(accountId, siteId, { fitment, score }, teamId) {
  const tid = teamId || (await getTeamId())
  const payload = {}
  if (SOLUTION_FIT_LABELS.has(fitment)) payload.fitment = fitment
  if (typeof score === 'number' && Number.isFinite(score) && score >= 0 && score <= 1) {
    payload.score = Math.round(score * 20) / 20
  }
  const { error } = await supabase
    .from(SITE_DATA_TABLE)
    .update({
      solution_fit: Object.keys(payload).length ? payload : null,
      updated_at: new Date().toISOString(),
    })
    .eq('team_id', tid)
    .eq('account_id', accountId)
    .eq('site_id', siteId)
  if (error) throw error
}

export { asList, isNonEmptyObject }

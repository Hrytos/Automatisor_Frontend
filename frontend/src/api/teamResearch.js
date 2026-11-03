import { apiPost } from '../lib/apiClient.js'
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
import { flattenSolutionKeyedList, solutionKeyedListHasItems } from '../lib/solutionKeyedData.js'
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

export function addressFromSite(site) {
  if (!site) return ''
  return (
    site.full_address ||
    [site.street, site.city, site.state, site.zip].filter(Boolean).join(', ')
  )
}

export async function getTeamAccountBaseResearch(accountId) {
  return apiPost('/team-research/get-account-base', { accountId })
}

export async function getTeamAccountResearch(accountId, teamId) {
  const tid = teamId || (await getTeamId())
  return apiPost('/team-research/get-account', { accountId, teamId: tid })
}

export async function listTeamSiteResearch(accountId, teamId) {
  const tid = teamId || (await getTeamId())
  return (await apiPost('/team-research/list-sites', { accountId, teamId: tid })) || []
}

export async function listTeamResearch(accountId, teamId) {
  const tid = teamId || (await getTeamId())
  return (await apiPost('/team-research/list-rows', { accountId, teamId: tid })) || []
}

/**
 * All team portfolio sites → merged research row keyed by site_id (one batch load for ICP, etc.).
 */
export async function listTeamResearchSiteMap(teamId) {
  const tid = teamId || (await getTeamId())
  const bySite = (await apiPost('/team-research/site-map', { teamId: tid })) || {}
  return new Map(Object.entries(bySite))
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

/** Ensure platform + team account research rows exist (no site required). */
export async function ensureTeamAccountResearchRow(accountId, teamId) {
  const tid = teamId || (await getTeamId())
  if (!accountId) return null
  return apiPost('/team-research/ensure-account-row', { accountId, teamId: tid })
}

export async function ensureTeamSiteResearchRow({ accountId, siteId, siteAddress }) {
  const teamId = await getTeamId()
  if (!accountId || !siteId) return null
  return apiPost('/team-research/ensure-site-row', { teamId, accountId, siteId, siteAddress })
}

export async function saveTeamAccountSignals(accountId, accountLevelSignals, teamId) {
  const tid = teamId || (await getTeamId())
  await apiPost('/team-research/save-account', {
    teamId: tid,
    accountId,
    signals: accountLevelSignals,
    fields: ['signals'],
  })
}

export async function saveTeamAccountSignalsAndInsights(
  accountId,
  accountLevelSignals,
  accountLevelInsights,
  teamId,
) {
  const tid = teamId || (await getTeamId())
  await apiPost('/team-research/save-account', {
    teamId: tid,
    accountId,
    signals: accountLevelSignals,
    insights: accountLevelInsights,
    fields: ['signals', 'insights'],
  })
}

export async function saveTeamAccountInsights(accountId, accountLevelInsights, teamId) {
  const tid = teamId || (await getTeamId())
  await apiPost('/team-research/save-account', {
    teamId: tid,
    accountId,
    insights: accountLevelInsights,
    fields: ['insights'],
  })
}

export async function saveTeamSiteSignals(accountId, siteId, facilityLevelSignals, teamId) {
  const tid = teamId || (await getTeamId())
  await apiPost('/team-research/save-site', {
    teamId: tid,
    accountId,
    siteId,
    signals: facilityLevelSignals,
    fields: ['signals'],
  })
}

export async function saveTeamSiteSignalsAndInsights(
  accountId,
  siteId,
  facilityLevelSignals,
  facilityLevelInsights,
  teamId,
) {
  const tid = teamId || (await getTeamId())
  await apiPost('/team-research/save-site', {
    teamId: tid,
    accountId,
    siteId,
    signals: facilityLevelSignals,
    insights: facilityLevelInsights,
    fields: ['signals', 'insights'],
  })
}

export async function saveTeamSiteInsights(accountId, siteId, facilityLevelInsights, teamId) {
  const tid = teamId || (await getTeamId())
  await apiPost('/team-research/save-site', {
    teamId: tid,
    accountId,
    siteId,
    insights: facilityLevelInsights,
    fields: ['insights'],
  })
}

export async function saveTeamSiteSolutionFit(accountId, siteId, { fitment, score }, teamId) {
  const tid = teamId || (await getTeamId())
  await apiPost('/team-research/save-site-solution-fit', { teamId: tid, accountId, siteId, fitment, score })
}

export { asList, isNonEmptyObject }

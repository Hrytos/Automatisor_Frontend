import { asList, listTeamResearchSiteMap } from './teamResearch.js'
import { serializeContextTier } from '../utils/contextSerialize.js'

const MAX_SIGNALS = 6

function unpackContextColumn(raw) {
  const value = raw ?? {}
  return {
    high: value.high ?? value.report_context_high ?? {},
    all: value.all ?? value.report_context_all ?? {},
  }
}

function formatSignalTitles(signals) {
  if (!signals?.length) return '(none)'
  return signals
    .slice(0, MAX_SIGNALS)
    .map((s) => String(s.signal || s.field || '').trim())
    .filter(Boolean)
    .join('\n') || '(none)'
}

function facilityLabel(address, siteId) {
  const addr = String(address || '').trim()
  if (addr) return addr
  if (siteId) return `Site ${siteId}`
  return '(unknown facility)'
}

function matchSiteId(match) {
  return String(match?.facility_key || match?.site_id || '').trim()
}

function matchAccountId(match) {
  return match?.abm_account_id || match?.account_id || ''
}

function serializeFacilityBlock(match, researchRow) {
  const siteId = matchSiteId(match)
  const accountName =
    match.account_name ||
    researchRow?.account_name ||
    '(unknown account)'
  const label = facilityLabel(
    match.facility_address || match.facility || researchRow?.site_address,
    siteId,
  )
  const fitment = match.fitment || '(unknown)'

  if (!researchRow) {
    return [
      `### ${accountName} — ${label}`,
      `**ICP fit: ${fitment}**`,
      '',
      '_Research data not loaded for this site._',
    ].join('\n')
  }

  const accountSignals = formatSignalTitles(asList(researchRow.account_level_signals, 'signals'))
  const facilitySignals = formatSignalTitles(asList(researchRow.facility_level_signals, 'signals'))
  const accountContext = unpackContextColumn(researchRow.account_level_context)
  const siteContext = unpackContextColumn(researchRow.site_level_context)

  return [
    `### ${accountName} — ${label}`,
    `**ICP fit: ${fitment}**`,
    '',
    '#### Account-level signals',
    accountSignals,
    '',
    '#### Facility-level signals',
    facilitySignals,
    '',
    '#### Account context (well-verified)',
    serializeContextTier(accountContext.high) || '(none)',
    '',
    '#### Account context (additional)',
    serializeContextTier(accountContext.all) || '(none)',
    '',
    '#### Site context (well-verified)',
    serializeContextTier(siteContext.high) || '(none)',
    '',
    '#### Site context (additional)',
    serializeContextTier(siteContext.all) || '(none)',
  ].join('\n')
}

/** Session scope for segment-wide ICP Ask (Discover). */
export function icpSegmentContextScope(icpId) {
  return `icp_segment:${icpId}`
}

/** Session scope for one facility within a segment (Account / Facilities pages). */
export function icpFacilityContextScope(icpId, siteId) {
  return `icp_segment:${icpId}:${siteId}`
}

/** topic_ref for facility-scoped segment Ask. */
export function icpFacilityTopicRef(icpId, siteId) {
  return `${icpId}:${siteId}`
}

/**
 * Build pre-serialized evidence for ICP Ask — same stack as ICP scoring
 * (account + site signals and context per facility).
 */
export async function getIcpAskContext({
  criteria = '',
  segmentName = '',
  segmentFitment = 'Medium',
  matches = [],
  accountIdFilter = '',
  siteIdFilter = '',
} = {}) {
  const researchBySiteId = await listTeamResearchSiteMap()

  let scoped = Array.isArray(matches) ? [...matches] : []
  const accountFilter = String(accountIdFilter || '').trim()
  const siteFilter = String(siteIdFilter || '').trim()

  if (accountFilter) {
    scoped = scoped.filter((m) => matchAccountId(m) === accountFilter)
  }
  if (siteFilter) {
    scoped = scoped.filter((m) => matchSiteId(m) === siteFilter)
  }

  const blocks = scoped.map((match) => {
    const siteId = matchSiteId(match)
    const researchRow = siteId ? researchBySiteId.get(siteId) : null
    return serializeFacilityBlock(match, researchRow)
  })

  return {
    segmentName: String(segmentName || '').trim() || '(unnamed segment)',
    criteria: String(criteria || '').trim() || '(no criteria provided)',
    segmentFitment: segmentFitment || 'Medium',
    facilityCount: scoped.length,
    facilityEvidence: blocks.length ? blocks.join('\n\n---\n\n') : '(no facilities in scope)',
  }
}

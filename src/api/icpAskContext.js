import { unpackIcpContextColumn } from '../lib/icpEvidence.js'
import { listTeamResearchSiteMap } from './teamResearch.js'
import { serializeContextTier } from '../utils/contextSerialize.js'
import { icpMatchAccountId, icpMatchSiteId } from './icp.js'

function facilityLabel(address, siteId) {
  const addr = String(address || '').trim()
  if (addr) return addr
  if (siteId) return `Site ${siteId}`
  return '(unknown facility)'
}

function matchSiteId(match) {
  return icpMatchSiteId(match)
}

function matchAccountId(match) {
  return icpMatchAccountId(match)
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

  const accountContext = unpackIcpContextColumn(researchRow.account_level_context)
  const siteContext = unpackIcpContextColumn(researchRow.site_level_context)

  return [
    `### ${accountName} — ${label}`,
    `**ICP fit: ${fitment}**`,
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

/** Session scope for segment-wide ICP Ask (Qualify page). */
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
 * Build pre-serialized evidence for ICP Ask — account + site research context
 * per facility (no solution-derived signals).
 */
export async function getIcpAskContext({
  criteria = '',
  segmentName = '',
  segmentFitment = 'Medium',
  matches = [],
  accountIdFilter = '',
  siteIdFilter = '',
  siteIdsInclude = null,
} = {}) {
  const researchBySiteId = await listTeamResearchSiteMap()

  let scoped = Array.isArray(matches) ? [...matches] : []
  const accountFilter = String(accountIdFilter || '').trim()
  const siteFilter = String(siteIdFilter || '').trim()
  const includeSet =
    Array.isArray(siteIdsInclude) && siteIdsInclude.length
      ? new Set(siteIdsInclude.map((id) => String(id || '').trim()).filter(Boolean))
      : null

  if (accountFilter) {
    scoped = scoped.filter((m) => matchAccountId(m) === accountFilter)
  }
  if (siteFilter) {
    scoped = scoped.filter((m) => matchSiteId(m) === siteFilter)
  }
  if (includeSet) {
    scoped = scoped.filter((m) => includeSet.has(matchSiteId(m)))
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

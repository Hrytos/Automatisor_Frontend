import { apiJob, apiPost } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'
import { listIcpSegments } from '../api/icp.js'

/** ICP scoring runs in the backend (backend/app/domain/icp_segments.py). */

export function aggregateFitment(matches) {
  if (!matches?.length) return 'Low'
  if (matches.some((m) => m.fitment === 'High')) return 'High'
  if (matches.some((m) => m.fitment === 'Medium')) return 'Medium'
  return 'Low'
}

/** Score one site against every saved ICP segment and upsert/remove matches. */
export async function matchSiteAgainstExistingIcpSegments(accountId, siteId, { address } = {}) {
  const teamId = await getTeamId()
  return apiJob('/icp/match-site', { teamId, accountId, siteId: String(siteId || ''), address: address || null })
}

/** Score research-ready facilities against ICP criteria. */
export async function findIcpMatches(criteria) {
  const trimmed = String(criteria || '').trim()
  if (!trimmed) throw new Error('Describe profile criteria before matching')
  const teamId = await getTeamId()
  const result = await apiJob('/icp/find-matches', { teamId, criteria: trimmed })
  const ordered = result?.matches || []
  if (result?.scoringFailures) ordered.scoringFailures = result.scoringFailures
  return ordered
}

/** Persist ICP segment (facility matches keyed by site_id). */
export async function saveIcpSegment({ segmentName, criteria, matches, criteriaDisplay = null }) {
  const teamId = await getTeamId()
  return apiPost('/icp/save-segment', { teamId, segmentName, criteria, matches: matches || [], criteriaDisplay })
}

/** Update matches when criteria already exists — avoids duplicate segment rows. */
export async function saveOrUpdateIcpSegmentByCriteria({
  segmentName,
  criteria,
  matches,
  source,
  criteriaDisplay = null,
} = {}) {
  const teamId = await getTeamId()
  return apiPost('/icp/save-or-update-by-criteria', {
    teamId,
    segmentName: segmentName || null,
    criteria: criteria || null,
    matches: matches || [],
    source: source || null,
    criteriaDisplay,
  })
}

export { listIcpSegments }

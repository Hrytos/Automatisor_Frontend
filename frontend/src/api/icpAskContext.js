/**
 * ICP Ask scope keys. The evidence itself is built by the backend
 * (backend/app/domain/ask_research.py get_icp_ask_context).
 */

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

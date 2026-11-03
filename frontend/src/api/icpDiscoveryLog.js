import { apiPost } from '../lib/apiClient.js'

/**
 * Append one Qualify run to the log (written when a segment is saved).
 *
 * Review-only: nothing reads this back into the app, so a failure here must
 * never fail segment creation — callers log and carry on.
 */
export async function logIcpDiscovery({
  icpId,
  userCriteria,
  resolvedCriteria,
  questionLogging,
  corpusSiteIds,
  corpusAccountIds,
} = {}) {
  if (!icpId) throw new Error('icpId is required to log a discovery run')
  return apiPost('/icp/log-discovery', {
    icpId,
    userCriteria,
    resolvedCriteria,
    questionLogging,
    corpusSiteIds,
    corpusAccountIds,
  })
}

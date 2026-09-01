import { supabase } from '../lib/supabaseClient.js'

const DISCOVERY_LOG_TABLE = 'ICP_discovery_logging'

/**
 * Append one Discover run to the log (written when a segment is saved).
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

  const asIds = (value) =>
    Array.isArray(value) ? [...new Set(value.map((id) => String(id || '').trim()).filter(Boolean))] : []

  const siteIds = asIds(corpusSiteIds)
  const accountIds = asIds(corpusAccountIds)

  const { data, error } = await supabase
    .from(DISCOVERY_LOG_TABLE)
    .insert({
      icp_id: icpId,
      user_criteria: String(userCriteria || '').trim(),
      resolved_criteria: String(resolvedCriteria || '').trim(),
      question_logging:
        questionLogging && typeof questionLogging === 'object' ? questionLogging : {},
      corpus_site_ids: siteIds,
      corpus_account_ids: accountIds,
    })
    .select('discovery_id')
    .single()

  if (error) throw error
  return data?.discovery_id || null
}

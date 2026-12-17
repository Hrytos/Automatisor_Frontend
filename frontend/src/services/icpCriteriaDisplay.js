/**
 * Display-only formatter: turns long criteria rubric text into UI card JSON.
 * Never used for ranking or synthesis. The model call runs in the backend
 * (backend/app/domain/icp_criteria_display.py).
 */

import { apiPost } from '../lib/apiClient.js'
import { reportError } from '../lib/sentry.js'

export { normalizeCriteriaDisplay } from '../lib/icpCriteriaDisplayModel.js'

const inFlight = new Map()
const cache = new Map()

export async function formatCriteriaDisplay(criteriaText, { onProgress } = {}) {
  const criteria = String(criteriaText || '').trim()
  if (!criteria) return null
  if (cache.has(criteria)) return cache.get(criteria)
  if (inFlight.has(criteria)) return inFlight.get(criteria)

  onProgress?.('Formatting criteria for display…')
  const promise = apiPost('/icp/format-criteria-display', { criteria })
    .then((normalized) => {
      if (normalized) cache.set(criteria, normalized)
      return normalized || null
    })
    .catch((err) => {
      reportError(err, { area: 'icp.criteria_display', criteriaLength: criteria.length })
      console.warn('[icp] criteria display failed:', err?.message || err)
      return null
    })
    .finally(() => inFlight.delete(criteria))
  inFlight.set(criteria, promise)
  return promise
}

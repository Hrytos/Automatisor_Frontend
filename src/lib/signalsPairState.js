import { flattenSolutionKeyedList, solutionKeyedListHasItems } from './solutionKeyedData.js'

function isNonEmptyList(value) {
  if (solutionKeyedListHasItems(value, { nestedKey: 'signals' })) return true
  if (solutionKeyedListHasItems(value, { nestedKey: 'insights' })) return true
  return Array.isArray(value) ? value.length > 0 : false
}

export function legacySignalsWithoutEvidence(signals) {
  if (!signals?.length) return false
  return !signals.some((row) => (row.evidenceFields || row.evidence_fields || []).length > 0)
}

export function storedAccountSignals(row) {
  return flattenSolutionKeyedList(row?.account_level_signals, { nestedKey: 'signals' })
}

export function storedSiteSignals(row) {
  return flattenSolutionKeyedList(row?.facility_level_signals, { nestedKey: 'signals' })
}

/** Account row needs extract+persist (missing pair or legacy signals without evidence labels). */
export function accountSignalsInsightsNeedWork(row, { force = false } = {}) {
  if (force) return true
  if (!isNonEmptyList(row?.account_level_signals)) return true
  if (!isNonEmptyList(row?.account_level_insights)) return true
  return legacySignalsWithoutEvidence(storedAccountSignals(row))
}

/** Site research row needs extract+persist. */
export function siteSignalsInsightsNeedWork(row, { force = false } = {}) {
  if (force) return true
  if (!isNonEmptyList(row?.facility_level_signals)) return true
  if (!isNonEmptyList(row?.facility_level_insights)) return true
  return legacySignalsWithoutEvidence(storedSiteSignals(row))
}

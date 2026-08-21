import { flattenContextTier } from '../utils/contextSerialize.js'

/** Signal confidence tiers used as evidence for ICP scoring and Ask. */
const ICP_SIGNAL_CONFIDENCES = new Set(['High', 'Medium'])

function hasContextTierContent(tier) {
  if (typeof tier === 'string') return !!tier.trim() && tier.trim() !== '(no data)'
  if (!tier || typeof tier !== 'object') return false
  return flattenContextTier(tier).length > 0
}
export function unpackIcpContextColumn(raw) {
  const value = raw ?? {}
  return {
    high: value.high ?? value.report_context_high ?? {},
    all: value.all ?? value.report_context_all ?? {},
  }
}

/** Keep only High/Medium confidence signals for ICP evidence. */
export function filterIcpSignals(signals) {
  if (!Array.isArray(signals)) return []
  return signals.filter((s) => ICP_SIGNAL_CONFIDENCES.has(s?.confidence))
}

/** True when at least one High/Medium signal or context tier has content. */
export function hasIcpScoringEvidence({
  accountSignals = [],
  facilitySignals = [],
  accountContext = {},
  siteContext = {},
} = {}) {
  if (filterIcpSignals(accountSignals).length > 0) return true
  if (filterIcpSignals(facilitySignals).length > 0) return true

  const accountPack = unpackIcpContextColumn(accountContext)
  const sitePack = unpackIcpContextColumn(siteContext)

  if (hasContextTierContent(accountPack.high) || hasContextTierContent(accountPack.all)) {
    return true
  }
  if (hasContextTierContent(sitePack.high) || hasContextTierContent(sitePack.all)) {
    return true
  }
  return false
}

export function formatIcpSignalTitles(signals, { max = 6 } = {}) {  const filtered = filterIcpSignals(signals)
  if (!filtered.length) return '(none)'
  return (
    filtered
      .slice(0, max)
      .map((s) => String(s.signal || s.field || '').trim())
      .filter(Boolean)
      .join('\n') || '(none)'
  )
}

import { buildResearchFieldPool, getResearchField } from '../lib/researchFieldPool.js'

function signalTier(signal) {
  return String(signal.confidence || '').toLowerCase().startsWith('high') ? 'high' : 'all'
}

/**
 * Build insights from the exact evidence fields named by signal extraction.
 * Fields are resolved again against the scoped report/context, so model output
 * cannot introduce facts or cross account/site boundaries.
 */
export function buildInsights(signals, { report, context, scope, facility } = {}) {
  const pool = buildResearchFieldPool({ report, context, scope })
  const insights = []
  const seenFieldValue = new Set()

  for (const signal of signals || []) {
    const signalName = String(signal?.signal || '').trim()
    if (!signalName) continue

    const tier = signalTier(signal)
    const seenInSignal = new Set()
    for (const label of signal.evidenceFields || []) {
      const field =
        getResearchField(pool, label, tier) ||
        getResearchField(pool, label, tier === 'high' ? 'all' : 'high')
      if (!field || seenInSignal.has(field.label.toLowerCase())) continue
      seenInSignal.add(field.label.toLowerCase())

      const valueKey = `${field.label.toLowerCase()}|${String(field.value ?? '').trim().toLowerCase()}`
      if (seenFieldValue.has(valueKey)) continue
      seenFieldValue.add(valueKey)

      const insight = {
        key: `${signalName}::${field.label}`,
        field: field.label,
        value: field.value,
        description: field.description,
        signal: signalName,
        confidence: tier === 'high' ? 'High' : 'Medium',
      }
      if (facility) insight.facility = facility
      insights.push(insight)
    }
  }

  return insights
}

export function extractAccountInsights({ signals, accountReport, accountContext }) {
  return buildInsights(signals, {
    report: accountReport,
    context: accountContext,
    scope: 'account',
  })
}

export function extractSiteInsights({ signals, siteReport, siteContext, siteLabel }) {
  return buildInsights(signals, {
    report: siteReport,
    context: siteContext,
    scope: 'site',
    facility: siteLabel,
  })
}

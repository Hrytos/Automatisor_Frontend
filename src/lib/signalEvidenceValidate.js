import { buildResearchFieldPool, getResearchField } from './researchFieldPool.js'

function resolveEvidenceField(pool, requestedLabel, tier) {
  const exact = getResearchField(pool, requestedLabel, tier)
  if (exact) return exact

  const prefix = requestedLabel.split(':', 1)[0].trim()
  const prefixed = getResearchField(pool, prefix, tier)
  if (prefixed) return prefixed

  const requested = requestedLabel.toLowerCase()
  for (const field of pool.values()) {
    if (field.tier !== tier) continue
    const sourceText = `${field.value} ${field.description}`.toLowerCase()
    if (
      field.label.toLowerCase() === requested ||
      requested.includes(field.value.toLowerCase()) ||
      requested.includes(field.description.toLowerCase())
    ) {
      return field
    }
  }

  return null
}

export function validateEvidenceFields(signals, { report, context, scope } = {}) {
  const pool = buildResearchFieldPool({ report, context, scope })

  return signals.flatMap((signal) => {
    const labels = signal.evidenceFields || []
    if (!labels.length) return []

    const preferredTier = signal.confidence === 'High' ? 'high' : 'all'
    const fallbackTier = preferredTier === 'high' ? 'all' : 'high'
    const fields = labels
      .map(
        (label) =>
          resolveEvidenceField(pool, label, preferredTier) || resolveEvidenceField(pool, label, fallbackTier),
      )
      .filter(Boolean)
    if (!fields.length) return []

    const usedHighTier = fields.some((field) => field.tier === 'high')
    return [{
      ...signal,
      confidence: usedHighTier && preferredTier === 'high' ? 'High' : 'Medium',
      evidenceFields: fields.map((field) => field.label),
    }]
  })
}

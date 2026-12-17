const RULE_KINDS = new Set(['evidence', 'primary', 'fallback', 'exclude'])
const MAX_CARDS = 6

function slugId(label, index) {
  const base = String(label || 'criteria')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
  return base || `card_${index}`
}

export function normalizeCriteriaDisplay(raw) {
  if (!raw || typeof raw !== 'object') return null
  const cardsIn = Array.isArray(raw.cards) ? raw.cards : []
  const cards = cardsIn.slice(0, MAX_CARDS).map((card, index) => {
    const label = String(card?.label || '').trim()
    const value = String(card?.value || '').trim()
    if (!label || !value) return null
    const rules = (Array.isArray(card?.rules) ? card.rules : [])
      .map((rule) => {
        const kind = String(rule?.kind || '').trim().toLowerCase()
        const text = String(rule?.text || '').trim()
        if (!RULE_KINDS.has(kind) || !text) return null
        return { kind, text }
      })
      .filter(Boolean)
    return {
      id: String(card?.id || '').trim() || slugId(label, index),
      label,
      value,
      detail: String(card?.detail || '').trim(),
      rules,
    }
  }).filter(Boolean)
  if (!cards.length) return null
  return { cards }
}

/** Legacy: metadata.criteria_display (pre column migration). */
export function criteriaDisplayFromMetadata(metadata) {
  const meta = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {}
  const raw = meta.criteria_display
  if (!raw) return null
  return normalizeCriteriaDisplay(raw)
}

/** DB column or app row → normalized display JSON for writes. */
export function serializeCriteriaDisplayForDb(raw) {
  if (raw == null) return null
  return normalizeCriteriaDisplay(raw)
}

/** Column criteria_display → app criteriaDisplay (column first, then legacy metadata). */
export function criteriaDisplayFromIcpRow(row) {
  if (row?.criteriaDisplay) return normalizeCriteriaDisplay(row.criteriaDisplay)
  if (row?.criteria_display != null) return normalizeCriteriaDisplay(row.criteria_display)
  return criteriaDisplayFromMetadata(row?.metadata)
}
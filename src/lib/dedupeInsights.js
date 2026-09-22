const CONFIDENCE_RANK = { High: 0, Medium: 1, Low: 2 }

function normText(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
}

/** Collapse duplicate insight rows (same site/facility + field + value). Keeps best confidence & richest description. */
export function dedupeInsightRows(rows) {
  const map = new Map()

  for (const row of rows || []) {
    const field = normText(row.field)
    if (!field) continue

    const value = normText(row.value)
    const siteId = String(row.siteId || '').trim()
    const facility = normText(row.facility)
    const dedupeKey = siteId ? `site:${siteId}|${field}|${value}` : `fac:${facility}|${field}|${value}`

    const existing = map.get(dedupeKey)
    if (!existing) {
      map.set(dedupeKey, row)
      continue
    }

    const existingRank = CONFIDENCE_RANK[existing.confidence] ?? 9
    const rowRank = CONFIDENCE_RANK[row.confidence] ?? 9
    const existingDesc = String(existing.description || '').trim().length
    const rowDesc = String(row.description || '').trim().length

    if (rowRank < existingRank || (rowRank === existingRank && rowDesc > existingDesc)) {
      map.set(dedupeKey, { ...row, key: existing.key ?? row.key })
    }
  }

  return [...map.values()]
}

/**
 * Signals / insights are stored per team solution key:
 *   { "1": [ { signal, ... } ], "2": [ ... ] }
 *
 * Legacy flat arrays are treated as solution "1".
 */

const DEFAULT_SOLUTION_KEY = '1'

export function solutionKeyString(key) {
  if (key == null || key === '') return DEFAULT_SOLUTION_KEY
  return String(key)
}

/** Normalize legacy array → { "1": [...] }. */
export function normalizeSolutionKeyedList(raw, { nestedKey } = {}) {
  if (Array.isArray(raw)) {
    return raw.length ? { [DEFAULT_SOLUTION_KEY]: raw } : {}
  }
  if (!raw || typeof raw !== 'object') return {}

  if (nestedKey && Array.isArray(raw[nestedKey])) {
    return raw[nestedKey].length ? { [DEFAULT_SOLUTION_KEY]: raw[nestedKey] } : {}
  }

  const out = {}
  for (const [key, value] of Object.entries(raw)) {
    if (!Array.isArray(value)) continue
    if (!value.length) continue
    out[solutionKeyString(key)] = value
  }
  return out
}

export function solutionKeyedListHasItems(raw, nestedKey) {
  const map = normalizeSolutionKeyedList(raw, { nestedKey })
  return Object.values(map).some((items) => items.length > 0)
}

/**
 * Flat list for one solution, or merged across keys when solutionKey omitted.
 * Each item gets optional solutionKey / solutionLabel for UI.
 */
function collectFlattenedItems(map, keys, solutionLabels, { multiKeyLabels = false } = {}) {
  const out = []
  for (const key of keys) {
    const items = map[key] || []
    const label = solutionLabels?.[key] || `Solution ${key}`
    for (const item of items) {
      out.push({
        ...item,
        solutionKey: key,
        solutionLabel: multiKeyLabels ? label : keys.length > 1 ? label : undefined,
      })
    }
  }
  return out
}

export function flattenSolutionKeyedList(raw, { solutionKey, solutionKeys, nestedKey, solutionLabels } = {}) {
  const map = normalizeSolutionKeyedList(raw, { nestedKey })
  const storedKeys = Object.keys(map).map(solutionKeyString)
  const keys = solutionKey
    ? [solutionKeyString(solutionKey)]
    : solutionKeys?.length
      ? solutionKeys.map(solutionKeyString)
      : storedKeys

  let out = collectFlattenedItems(map, keys, solutionLabels)

  // Signals may be stored under legacy/default keys (e.g. "1") while team solutions were renumbered.
  if (!out.length && !solutionKey && storedKeys.length) {
    out = collectFlattenedItems(map, storedKeys, solutionLabels, { multiKeyLabels: true })
  }

  return out
}

/** Wrap flat arrays for DB insert (default solution 1). */
export function toSolutionKeyedList(items, solutionKey = DEFAULT_SOLUTION_KEY) {
  const list = Array.isArray(items) ? items : []
  if (!list.length) return {}
  return { [solutionKeyString(solutionKey)]: list }
}

export { DEFAULT_SOLUTION_KEY }

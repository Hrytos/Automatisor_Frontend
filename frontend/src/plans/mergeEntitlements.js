function cloneJson(value) {
  return value && typeof value === 'object' ? structuredClone(value) : value
}

/** Merge team plan_overrides onto the base plan entitlements (overrides win). */
export function mergeEntitlements(base, overrides) {
  const root = cloneJson(base) || {}
  const patch = overrides && typeof overrides === 'object' ? overrides : {}
  if (!Object.keys(patch).length) return root

  if (patch.limits && typeof patch.limits === 'object') {
    root.limits = { ...(root.limits || {}), ...patch.limits }
  }

  if (patch.features && typeof patch.features === 'object') {
    const nextFeatures = { ...(root.features || {}), ...patch.features }
    if (patch.features.integrations && typeof patch.features.integrations === 'object') {
      nextFeatures.integrations = {
        ...(root.features?.integrations || {}),
        ...patch.features.integrations,
      }
    }
    root.features = nextFeatures
  }

  if (patch.support !== undefined) {
    root.support = patch.support
  }

  return root
}

/** null limit means unlimited (for plan_overrides on internal teams). */
export function isWithinLimit(used, limit) {
  if (limit == null) return true
  if (!Number.isFinite(Number(limit))) return true
  return used < Number(limit)
}

/** True when adding addCount items stays within limit (inclusive cap). */
export function canAddMore(used, addCount, limit) {
  if (limit == null) return true
  if (!Number.isFinite(Number(limit))) return true
  return Number(used) + Number(addCount) <= Number(limit)
}

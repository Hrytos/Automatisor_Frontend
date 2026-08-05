/**
 * Flatten automatisor_customer_sites.report_metadata into Facility Research table rows.
 *
 * Leaf shape:
 *   { value, description, scopes?, … }
 * Scoped payload:
 *   { site?: { all?, high? }, account?: { all?, high? } }
 */

function humanizeKey(key) {
  return String(key || '')
    .replace(/^part_\d+_/, '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isLeaf(node) {
  return isPlainObject(node) && Object.prototype.hasOwnProperty.call(node, 'value')
}

function isScopedPayload(payload) {
  return isPlainObject(payload) && (isPlainObject(payload.site) || isPlainObject(payload.account))
}

function formatScalar(value) {
  if (value == null) return ''
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === 'string' ? item.trim() : formatScalar(item)))
      .filter(Boolean)
      .join('; ')
  }
  return ''
}

/** Pick text for a scope + confidence band from a leaf value/description payload. */
export function pickScopedText(payload, scopeKey, band) {
  if (payload == null || payload === '') return ''

  if (!isScopedPayload(payload)) {
    // Unscoped scalars only belong on Account scope.
    if (scopeKey !== 'account') return ''
    return formatScalar(payload)
  }

  const scopeObj = payload[scopeKey]
  if (!scopeObj) return ''
  if (typeof scopeObj === 'string') return scopeObj.trim()
  if (!isPlainObject(scopeObj)) return ''

  const preferred = formatScalar(scopeObj[band])
  if (preferred) return preferred
  // High mode: do not fall back to all.
  if (band === 'high') return ''
  return formatScalar(scopeObj.all)
}

function leafHasContent(leaf, scopeKey, band) {
  return !!(
    pickScopedText(leaf.value, scopeKey, band) || pickScopedText(leaf.description, scopeKey, band)
  )
}

function resolveScopes(leaf) {
  if (Array.isArray(leaf.scopes) && leaf.scopes.length) {
    return leaf.scopes.map((s) => String(s).toLowerCase()).filter((s) => s === 'site' || s === 'account')
  }
  if (isScopedPayload(leaf.value) || isScopedPayload(leaf.description)) {
    const scopes = []
    const src = isScopedPayload(leaf.value) ? leaf.value : leaf.description
    if (src.site) scopes.push('site')
    if (src.account) scopes.push('account')
    return scopes
  }
  // Plain string / array value → account-only.
  const plain = formatScalar(leaf.value) || formatScalar(leaf.description)
  return plain ? ['account'] : []
}

function walkLeaves(node, path, out) {
  if (!isPlainObject(node)) return
  if (isLeaf(node)) {
    out.push({ path: [...path], leaf: node })
    return
  }
  for (const [key, child] of Object.entries(node)) {
    walkLeaves(child, [...path, key], out)
  }
}

function groupAndFieldFromPath(path) {
  if (path.length >= 3) {
    return { group: humanizeKey(path[path.length - 2]), field: humanizeKey(path[path.length - 1]) }
  }
  if (path.length === 2) {
    return { group: humanizeKey(path[0]), field: humanizeKey(path[1]) }
  }
  return { group: 'Research', field: humanizeKey(path[0] || 'Field') }
}

/**
 * @param {object|null|undefined} reportMetadata — report_metadata JSON
 * @param {{ scopeIsSite?: boolean, confidenceHighOnly?: boolean }} options
 * @returns {Array<{ group, field, value, description, scope, confidence }>}
 */
export function reportMetadataToFields(reportMetadata, { scopeIsSite = false, confidenceHighOnly = false } = {}) {
  if (!isPlainObject(reportMetadata) || !Object.keys(reportMetadata).length) return []

  const scopeKey = scopeIsSite ? 'site' : 'account'
  const band = confidenceHighOnly ? 'high' : 'all'
  const scopeLabel = scopeIsSite ? 'Site' : 'Account'
  const confidenceLabel = confidenceHighOnly ? 'High' : 'All'

  const leaves = []
  walkLeaves(reportMetadata, [], leaves)

  const rows = []
  for (const { path, leaf } of leaves) {
    const scopes = resolveScopes(leaf)
    if (!scopes.includes(scopeKey)) continue
    if (!leafHasContent(leaf, scopeKey, band)) continue

    const { group, field } = groupAndFieldFromPath(path)
    rows.push({
      group,
      field,
      value: pickScopedText(leaf.value, scopeKey, band),
      description: pickScopedText(leaf.description, scopeKey, band),
      scope: scopeLabel,
      confidence: confidenceLabel,
    })
  }

  return rows
}

/** @deprecated Use reportMetadataToFields with DB report_metadata instead. */
export const facilityResearchFields = []

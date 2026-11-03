/**
 * Map automatisor_site_research.site_report into Facility Research rows
 * using Automatisor report_section_structure.json (labels, order, table types).
 *
 * Leaf shape:
 *   { value, description, scopes?, … }
 * Scoped payload:
 *   { site?: { all?, high? }, account?: { all?, high? } }
 */

import reportStructure from './report_section_structure.json'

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

export function getByPath(data, path) {
  if (!path) return data
  const parts = String(path).split('.').filter(Boolean)
  let cur = data
  for (const part of parts) {
    if (!isPlainObject(cur) && !Array.isArray(cur)) return undefined
    cur = cur[part]
  }
  return cur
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
  if (!isLeaf(leaf)) return false
  return !!(
    pickScopedText(leaf.value, scopeKey, band) || pickScopedText(leaf.description, scopeKey, band)
  )
}

function resolveLeaf(node, scopeKey, band) {
  if (!isLeaf(node)) return null
  if (!leafHasContent(node, scopeKey, band)) return null
  return {
    value: pickScopedText(node.value, scopeKey, band),
    description: pickScopedText(node.description, scopeKey, band),
  }
}

/**
 * If field points at a non-leaf object, flatten one level of child leaves
 * (e.g. nested objects under a configured field).
 */
function flattenFieldNode(node, label, scopeKey, band, out) {
  if (node == null) return

  if (isLeaf(node)) {
    const resolved = resolveLeaf(node, scopeKey, band)
    if (resolved) out.push({ field: label, ...resolved })
    return
  }

  if (Array.isArray(node)) {
    const text = formatScalar(node)
    if (text && scopeKey === 'account') {
      out.push({ field: label, value: text, description: '' })
    }
    return
  }

  if (!isPlainObject(node)) {
    const text = formatScalar(node)
    if (text && scopeKey === 'account') {
      out.push({ field: label, value: text, description: '' })
    }
    return
  }

  // Object of named children — emit each leaf child with "Label — Child"
  let emitted = false
  for (const [key, child] of Object.entries(node)) {
    if (isLeaf(child)) {
      const resolved = resolveLeaf(child, scopeKey, band)
      if (!resolved) continue
      out.push({
        field: `${label} — ${key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())}`,
        ...resolved,
      })
      emitted = true
    }
  }
  if (emitted) return

  // Deeper nest: walk leaves under this node with the configured label as prefix
  const stack = [{ node, prefix: label }]
  while (stack.length) {
    const { node: cur, prefix } = stack.pop()
    if (isLeaf(cur)) {
      const resolved = resolveLeaf(cur, scopeKey, band)
      if (resolved) out.push({ field: prefix, ...resolved })
      continue
    }
    if (!isPlainObject(cur)) continue
    for (const [key, child] of Object.entries(cur)) {
      const childLabel = `${prefix} — ${key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())}`
      stack.push({ node: child, prefix: childLabel })
    }
  }
}

function rowsFromKeyValueTable(reportMetadata, table, scopeKey, band) {
  const base = getByPath(reportMetadata, table.data_path)
  const out = []
  for (const rowConfig of table.rows || []) {
    const node = getByPath(base, rowConfig.field)
    flattenFieldNode(node, rowConfig.label || rowConfig.field, scopeKey, band, out)
  }
  return out
}

function rowsFromOperationalSnapshot(reportMetadata, table, scopeKey, band) {
  const base = getByPath(reportMetadata, table.data_path)
  const out = []
  for (const rowConfig of table.rows || []) {
    const operation = getByPath(base, rowConfig.field)
    if (!isPlainObject(operation)) continue
    const opLabel = rowConfig.label || rowConfig.field

    for (const [subKey, subLabel] of [
      ['nature', 'Nature Of Operation'],
      ['automation', 'Automation'],
    ]) {
      const resolved = resolveLeaf(operation[subKey], scopeKey, band)
      if (!resolved) continue
      out.push({
        field: `${opLabel} — ${subLabel}`,
        ...resolved,
      })
    }
  }
  return out
}

function rowsFromRecordsTable(reportMetadata, table, scopeKey, band) {
  const records = getByPath(reportMetadata, table.data_path)
  if (!Array.isArray(records)) return []

  const columns = table.columns || []
  const out = []

  records.forEach((record, recordIndex) => {
    if (!isPlainObject(record)) return
    const parts = []
    let any = false

    for (const col of columns) {
      const cell = getByPath(record, col.field)
      let value = ''
      let description = ''
      if (isLeaf(cell)) {
        const resolved = resolveLeaf(cell, scopeKey, band)
        if (!resolved) continue
        value = resolved.value
        description = resolved.description
      } else if (isScopedPayload(cell)) {
        value = pickScopedText(cell, scopeKey, band)
        if (!value) continue
      } else {
        // Plain scalars in record tables (OSHA, open roles) — show for both scopes.
        value = formatScalar(cell)
        if (!value) continue
      }
      any = true
      const text = [value, description].filter(Boolean).join(' — ')
      parts.push(`${col.label}: ${text}`)
    }

    if (!any && !parts.length) return
    out.push({
      field: `${table.title || 'Record'} ${recordIndex + 1}`,
      value: parts.join(' · '),
      description: '',
    })
  })

  return out
}

function collectTables(subsection) {
  if (subsection.tables?.length) {
    return subsection.tables.map((t) => ({
      ...t,
      parentTitle: subsection.title,
    }))
  }
  return [subsection]
}

function rowsForTable(reportMetadata, table, scopeKey, band) {
  const tableType = table.table_type || 'key_value'
  if (tableType === 'operational_snapshot') {
    return rowsFromOperationalSnapshot(reportMetadata, table, scopeKey, band)
  }
  if (tableType === 'records') {
    return rowsFromRecordsTable(reportMetadata, table, scopeKey, band)
  }
  return rowsFromKeyValueTable(reportMetadata, table, scopeKey, band)
}

/** Site row, then the matching Account row, then any Account-only fields. */
function mergeScopeRows(siteRows, accountRows) {
  const accountByField = new Map()
  for (const row of accountRows) {
    const list = accountByField.get(row.field) || []
    list.push(row)
    accountByField.set(row.field, list)
  }
  const seen = new Set()
  const out = []
  for (const row of siteRows) {
    if (seen.has(row.field)) continue
    seen.add(row.field)
    out.push(...siteRows.filter((item) => item.field === row.field).map((item) => ({ ...item, scope: 'Site' })))
    out.push(...(accountByField.get(row.field) || []).map((item) => ({ ...item, scope: 'Account' })))
  }
  for (const row of accountRows) {
    if (seen.has(row.field)) continue
    out.push({ ...row, scope: 'Account' })
  }
  return out
}

/**
 * @param {object|null|undefined} reportMetadata
 * @param {{ confidenceHighOnly?: boolean }} options
 * @returns {Array<{ section, sectionId, group, field, value, description, scope, confidence }>}
 */
export function reportMetadataToFields(reportMetadata, { confidenceHighOnly = false } = {}) {
  if (!isPlainObject(reportMetadata) || !Object.keys(reportMetadata).length) return []

  const band = confidenceHighOnly ? 'high' : 'all'
  const confidenceLabel = confidenceHighOnly ? 'High' : 'All'
  const rows = []

  for (const section of reportStructure.sections || []) {
    for (const subsection of section.subsections || []) {
      for (const table of collectTables(subsection)) {
        const fieldRows = mergeScopeRows(
          rowsForTable(reportMetadata, table, 'site', band),
          rowsForTable(reportMetadata, table, 'account', band),
        )
        const groupTitle = table.title || subsection.title
        for (const fr of fieldRows) {
          if (!fr.value && !fr.description) continue
          rows.push({
            section: section.section_title,
            sectionId: section.section_id,
            sectionDescription: section.section_description || '',
            group: groupTitle,
            field: fr.field,
            value: fr.value || '',
            description: fr.description || '',
            scope: fr.scope,
            confidence: confidenceLabel,
          })
        }
      }
    }
  }

  return rows
}

export function getReportUiMeta() {
  return reportStructure.report_ui || {
    report_title: 'Site Pre-Assessment',
    report_subtitle: 'Operational Intelligence & Automation Fit Analysis',
  }
}

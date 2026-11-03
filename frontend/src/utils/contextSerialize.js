/**
 * Shared context serialization utilities.
 * Used by both Ask Automatisor chat and the fitment classifier.
 *
 * The context stored in team account/site research tables uses four table_type shapes:
 *   key_value            → rows[{ field, label, value, description }]
 *   group                → tables[{ title, rows[...] }]
 *   operational_snapshot → operations[{ operation, fields[...] }]
 *   records              → columns[{ field, label }] + records[{ row, cells }]
 */

const DESCRIPTION_LIMIT = 400

function joinLabel(...parts) {
  return parts.filter(Boolean).join(' › ')
}

function pushFact(results, section, label, value, description) {
  if (value === null || value === undefined) return
  const text = String(value).trim()
  if (!text) return
  results.push({
    section,
    label: label || '',
    value: text,
    description: description ? String(description).trim() : '',
  })
}

function flattenItem(results, item, parentLabel) {
  const label = joinLabel(parentLabel, item.title || item.id)

  switch (item.table_type) {
    case 'group':
      for (const table of item.tables || []) {
        flattenItem(results, table, label)
      }
      break

    case 'operational_snapshot':
      for (const op of item.operations || []) {
        const opLabel = joinLabel(label, op.operation)
        for (const field of op.fields || []) {
          pushFact(results, opLabel, field.label || field.field, field.value, field.description)
        }
      }
      break

    case 'records': {
      const columns = item.columns || []
      for (const record of item.records || []) {
        const cells = record.cells || {}
        const firstField = columns[0]?.field
        const rowName = firstField && cells[firstField]?.value ? cells[firstField].value : `Row ${record.row ?? ''}`
        const rowLabel = joinLabel(label, String(rowName).slice(0, 80))
        for (const column of columns) {
          const cell = cells[column.field]
          if (!cell) continue
          pushFact(results, rowLabel, cell.label || column.label || column.field, cell.value, cell.description)
        }
      }
      break
    }

    default:
      for (const row of item.rows || []) {
        pushFact(results, label, row.label || row.field, row.value, row.description)
      }
      for (const table of item.tables || []) {
        flattenItem(results, table, label)
      }
      break
  }
}

/**
 * Flatten a context tier object into a list of fact records.
 */
export function flattenContextTier(tier) {
  if (!tier || typeof tier !== 'object') return []
  const results = []
  for (const section of tier.sections || []) {
    const sectionLabel = section.section_title || section.section_id || ''
    for (const item of section.items || []) {
      flattenItem(results, item, sectionLabel)
    }
  }
  return results
}

/**
 * Serialize a context tier into a compact multi-line string for prompt injection.
 * Each line: [Section › Sub] Label: Value — Description
 * Pre-serialized strings (messaging merge) are returned as-is.
 */
export function serializeContextTier(tier) {
  if (typeof tier === 'string') return tier.trim() ? tier : '(no data)'
  if (!tier || (typeof tier === 'object' && Object.keys(tier).length === 0)) {
    return '(no data)'
  }
  const facts = flattenContextTier(tier)
  if (!facts.length) return JSON.stringify(tier)
  return facts
    .map((f) => {
      const desc = f.description ? ` — ${f.description.slice(0, DESCRIPTION_LIMIT)}` : ''
      return `[${f.section}] ${f.label}: ${f.value}${desc}`
    })
    .join('\n')
}

/**
 * True when this address maps to a legacy POC scope key (oconomowoc / indianapolis).
 * Fitment eligibility is driven by research data on team_site_data + site_research,
 * not this helper.
 */
export function isPocFacilityAddress(address) {
  return facilityAddressToScope(address) != null
}

/**
 * Legacy scope keys for the two seeded POC addresses.
 * Ask/fitment for other sites use the full address + site_id research row instead.
 */
export function facilityAddressToScope(address) {
  if (!address) return null
  const lower = address.toLowerCase()
  if (lower.includes('indianapolis') || lower.includes('morris')) return 'indianapolis'
  if (lower.includes('oconomowoc') || lower.includes('valley rd')) return 'oconomowoc'
  return null
}

export const SCOPE_LABEL = {
  account: 'Account level',
  oconomowoc: 'Site: Oconomowoc (1100 Valley Rd)',
  indianapolis: 'Site: Indianapolis (7551 W Morris St)',
  messaging: 'Account + Oconomowoc + Indianapolis',
}

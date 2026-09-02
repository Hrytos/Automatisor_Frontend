import { flattenContextTier } from '../utils/contextSerialize.js'

export const FACILITY_SIZE_LABEL = 'Facility size (sqft)'

const SIZE_LABELS = new Set([
  'sqft',
  'building size',
  'building size sqft',
  'building size (square footage)',
  'facility size',
  'facility size (sqft)',
])

const OPERATION_LABELS = {
  inventory_staging: 'Inventory Staging',
  palletization: 'Palletization',
  picking: 'Picking',
  putaway: 'Putaway',
  replenishment: 'Replenishment',
  returns_handling: 'Returns Handling',
  storage: 'Storage',
  packing: 'Packing',
  trailer_loading_unloading: 'Trailer Loading Unloading',
  trailer_staging: 'Trailer Staging',
}

function text(value) {
  return value == null ? '' : String(value).trim()
}

function normalizeLabel(label) {
  const value = text(label)
  const lower = value.toLowerCase()
  if (SIZE_LABELS.has(lower) || lower.includes('square footage')) return FACILITY_SIZE_LABEL
  return value
}

function reportLabel(path) {
  const parts = path.split('.')
  const leaf = parts.at(-1)
  if ((leaf === 'nature' || leaf === 'automation') && parts.length > 1) {
    const operation = parts.at(-2)
    const label =
      OPERATION_LABELS[operation] ||
      operation.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())
    return `${label} — ${leaf === 'nature' ? 'Nature Of Operation' : 'Automation'}`
  }
  return leaf.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())
}

function* walkReport(value, path = '') {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      yield* walkReport(value[index], `${path}[${index}]`)
    }
    return
  }
  if (!value || typeof value !== 'object') return

  if (value.value && typeof value.value === 'object' && !Array.isArray(value.value)) {
    yield [path, value]
  }

  for (const [key, child] of Object.entries(value)) {
    if (key === 'value' || key === 'description' || key === 'scopes') continue
    yield* walkReport(child, path ? `${path}.${key}` : key)
  }
}

function addField(pool, label, tier, value, description) {
  const normalizedLabel = normalizeLabel(label)
  const normalizedValue = text(value)
  const normalizedDescription = text(description)
  if (!normalizedValue && !normalizedDescription) return
  pool.set(`${normalizedLabel.toLowerCase()}::${tier}`, {
    label: normalizedLabel,
    value: normalizedValue,
    description: normalizedDescription,
    tier,
  })
}

function collectReportFields(report, scope, pool) {
  for (const [path, node] of walkReport(report)) {
    const values = node.value?.[scope]
    const descriptions = node.description?.[scope]
    if (!values && !descriptions) continue

    for (const tier of ['high', 'all']) {
      addField(pool, reportLabel(path), tier, values?.[tier], descriptions?.[tier])
    }
  }
}

function collectContextFields(context, pool) {
  const source = context || {}
  for (const tier of ['high', 'all']) {
    const tierData = source[tier] || source[`report_context_${tier}`]
    for (const fact of flattenContextTier(tierData)) {
      addField(pool, fact.label || fact.field, tier, fact.value, fact.description)
    }
  }
}

export function buildResearchFieldPool({ report, context, scope }) {
  const pool = new Map()
  collectReportFields(report, scope, pool)
  collectContextFields(context, pool)
  return pool
}

export function getResearchField(pool, label, tier) {
  const normalizedLabel = normalizeLabel(label)
  return pool.get(`${normalizedLabel.toLowerCase()}::${tier === 'high' ? 'high' : 'all'}`) || null
}

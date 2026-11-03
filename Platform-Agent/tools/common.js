export const TOOL_VERSION = '1'

export const TOOL_RISK = Object.freeze({
  READ: 'read',
  WRITE: 'write',
  EXTERNAL: 'external',
})

export const APPROVAL_LEVEL = Object.freeze({
  NONE: 'none',
  REQUIRED: 'required',
})

export function text(value) {
  return String(value ?? '').trim()
}

export function optionalText(value) {
  const valueText = text(value)
  return valueText || null
}

export function asArray(value) {
  return Array.isArray(value) ? value : []
}

export function normalizeDomain(value) {
  const raw = text(value).toLowerCase()
  if (!raw) return null

  try {
    const withProtocol = raw.includes('://') ? raw : `https://${raw}`
    return new URL(withProtocol).hostname.replace(/^www\./, '')
  } catch {
    return raw
      .replace(/^[a-z]+:\/\//, '')
      .replace(/^www\./, '')
      .split('/')[0]
      .trim() || null
  }
}

export function dedupeBy(items, key) {
  const seen = new Set()
  const unique = []

  for (const item of items) {
    const value = key(item)
    if (!value || seen.has(value)) continue
    seen.add(value)
    unique.push(item)
  }

  return unique
}

export function validationError(message, details = {}) {
  const error = new Error(message)
  error.code = 'INVALID_TOOL_INPUT'
  error.details = details
  return error
}

export function createToolResult({
  status = 'preview',
  toolName,
  data = {},
  warnings = [],
  errors = [],
} = {}) {
  return {
    status,
    toolName,
    data,
    warnings,
    errors,
    affected: {
      accountIds: [],
      facilityIds: [],
      researchJobIds: [],
      campaignIds: [],
    },
  }
}

export function notImplemented(toolName) {
  const error = new Error(
    `${toolName} is defined but has no executor yet. Connect it to the server-side domain services before enabling execution.`,
  )
  error.code = 'TOOL_EXECUTOR_NOT_CONNECTED'
  return error
}

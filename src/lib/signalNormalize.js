export const MAX_SIGNAL_COUNT = 6

const VALID_RISKS = new Set(['High', 'Medium', 'Low'])
const VALID_CONFIDENCE = new Set(['High', 'Medium', 'Low'])

function textField(value) {
  if (value == null) return ''
  return typeof value === 'string' ? value.trim() : String(value).trim()
}

function normalizeEvidenceFields(value) {
  if (!Array.isArray(value)) return []
  return [...new Set(value.map(textField).filter(Boolean))]
}

function isPlaceholderTitle(title) {
  return /^signal\s+\d+$/i.test(title)
}

export function normalizeSignalRow(raw) {
  const signal = textField(raw?.signal || raw?.field)
  const description = textField(raw?.description)
  const costOfNotAutomating = textField(raw?.costOfNotAutomating || raw?.cost_of_not_automating)
  const risk = VALID_RISKS.has(raw?.risk) ? raw.risk : 'Medium'
  const confidence = VALID_CONFIDENCE.has(raw?.confidence) ? raw.confidence : 'Medium'
  const evidenceFields = normalizeEvidenceFields(raw?.evidenceFields || raw?.evidence_fields)
  return { signal, description, costOfNotAutomating, risk, confidence, evidenceFields }
}

/** Keep up to 6 evidence-backed signals; drop empty, placeholder, or duplicate titles. */
export function normalizeExtractedSignals(parsed) {
  const list = Array.isArray(parsed?.signals) ? parsed.signals : []
  const seen = new Set()
  const out = []

  for (const raw of list) {
    if (out.length >= MAX_SIGNAL_COUNT) break
    const row = normalizeSignalRow(raw)
    if (!row.signal || isPlaceholderTitle(row.signal)) continue
    if (!row.description) continue
    if (!row.evidenceFields.length) continue
    const key = row.signal.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(row)
  }

  return out
}

/** @deprecated use MAX_SIGNAL_COUNT */
export const TARGET_SIGNAL_COUNT = MAX_SIGNAL_COUNT

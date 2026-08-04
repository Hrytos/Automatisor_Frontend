/** Normalize company website/domain the same way Automatisor upsert does. */
export function normalizeDomain(raw) {
  let value = String(raw || '')
    .trim()
    .toLowerCase()
  if (!value) return ''

  value = value.replace(/^https?:\/\//, '')
  value = value.replace(/^www\./, '')
  value = value.split('/')[0]
  value = value.split('?')[0]
  value = value.split('#')[0]
  return value.trim()
}

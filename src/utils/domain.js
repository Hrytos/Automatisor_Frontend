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

/** Human-readable label from a company domain (e.g. target.com → Target). */
export function companyNameFromDomain(raw) {
  const domain = normalizeDomain(raw)
  if (!domain) return ''
  const label = domain.split('.')[0] || ''
  if (!label) return ''
  return label
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

/** Platform account / site label: domain wins when present. */
export function resolveAccountCompanyName({ name, domain } = {}) {
  const fromDomain = companyNameFromDomain(domain)
  if (fromDomain) return fromDomain
  return String(name || '').trim()
}

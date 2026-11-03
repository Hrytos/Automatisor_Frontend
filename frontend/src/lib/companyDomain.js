const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/

/** Strip protocol, www, path, and casing. Match orgs on this value. */
export function normalizeCompanyDomain(raw) {
  let value = String(raw || '').trim().toLowerCase()
  value = value.replace(/^https?:\/\//, '')
  value = value.replace(/^www\./, '')
  value = value.split('/')[0]
  value = value.split('?')[0]
  value = value.split('#')[0]
  value = value.replace(/:\d+$/, '')
  value = value.replace(/\.$/, '')
  return value
}

export function isValidCompanyDomain(domain) {
  return DOMAIN_RE.test(String(domain || ''))
}

export function companyDomainError(raw) {
  const domain = normalizeCompanyDomain(raw)
  if (!domain) return 'Enter the company website.'
  if (!isValidCompanyDomain(domain)) return 'Enter a valid website, for example acme.com.'
  return null
}

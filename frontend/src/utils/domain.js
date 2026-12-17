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

/** Host used to decide two websites are the same account. A subdomain stays different. */
export function domainMatchKey(raw) {
  return normalizeDomain(raw).replace(/:\d+$/, '').replace(/\.+$/, '')
}

/**
 * Business words that end many company domains. They are split off the end of a domain label, so
 * arnoldlogistics.com is "Arnold Logistics". Longest first, so "logistics" is tried before "logistic".
 */
const NAME_ENDINGS = [
  'transportation', 'manufacturing', 'international', 'distribution', 'fulfillment', 'enterprises',
  'warehousing', 'industries', 'industrial', 'worldwide', 'solutions', 'logistics', 'warehouse', 'beverages',
  'packaging', 'logistic', 'services', 'holdings', 'partners', 'products', 'trucking', 'shipping', 'beverage',
  'company', 'systems', 'freight', 'express', 'transport', 'brands', 'global', 'supply', 'stores', 'group',
  'foods', 'chain',
].sort((a, b) => b.length - a.length)

/** "arnoldlogisticsgroup" → ["arnold", "logistics", "group"]. The part left in front keeps 3 letters or more. */
function splitNameEndings(part) {
  const tail = []
  let rest = part
  for (;;) {
    const word = NAME_ENDINGS.find((w) => rest.endsWith(w) && rest.length - w.length >= 3)
    if (!word) break
    tail.unshift(word)
    rest = rest.slice(0, -word.length)
  }
  return [rest, ...tail]
}

/** Human-readable label from a company domain (target.com → Target, arnoldlogistics.com → Arnold Logistics). */
export function companyNameFromDomain(raw) {
  const domain = normalizeDomain(raw)
  if (!domain) return ''
  const label = domain.split('.')[0] || ''
  if (!label) return ''
  return label
    .split('-')
    .filter(Boolean)
    .flatMap(splitNameEndings)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

const LEGAL_ENDING = /[\s,]+(inc|llc|l\.l\.c|ltd|co|corp|corporation|company)\.?$/i
const lettersOnly = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '')

/**
 * Platform account / site label: domain wins when present. When the given
 * name is the domain spelled out ("Big Sky Fulfillment" for
 * bigskyfulfillment.com), the name is kept for its spacing, without "Inc" etc.
 */
export function resolveAccountCompanyName({ name, domain } = {}) {
  const given = String(name || '').trim()
  const fromDomain = companyNameFromDomain(domain)
  if (!fromDomain) return given
  const plain = given.replace(LEGAL_ENDING, '').trim()
  // Not an all-capitals name ("COREGISTICS"): the domain's "Coregistics" reads better.
  const shouting = plain === plain.toUpperCase() && !/\s/.test(plain)
  if (plain && !shouting && lettersOnly(plain) === lettersOnly(fromDomain)) return plain
  return fromDomain
}

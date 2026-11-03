/** Strip trailing country noise so DB addresses can match signal facility strings. */
export function normalizeAddress(address) {
  return String(address || '')
    .toLowerCase()
    .replace(/,?\s*united states$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function addressesMatch(a, b) {
  const na = normalizeAddress(a)
  const nb = normalizeAddress(b)
  if (!na || !nb) return false
  return na === nb || na.startsWith(nb) || nb.startsWith(na)
}

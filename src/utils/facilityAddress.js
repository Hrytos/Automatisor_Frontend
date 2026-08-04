import { normalizeAddress } from './addresses.js'

/** True when two facility addresses refer to the same site. */
export function facilitiesAddressMatch(a, b) {
  const na = normalizeAddress(a)
  const nb = normalizeAddress(b)
  if (!na || !nb) return false
  return na === nb || na.startsWith(nb) || nb.startsWith(na)
}

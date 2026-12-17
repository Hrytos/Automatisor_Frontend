/** @typedef {{ street?: string, city?: string, state?: string, zip?: string, country?: string }} AddressParts */

function readComponentName(component, { short = false } = {}) {
  if (!component) return ''
  if (short) return String(component.shortText || component.short_name || '').trim()
  return String(component.longText || component.long_name || '').trim()
}

function findComponent(components, type) {
  return (components || []).find((c) => (c.types || []).includes(type))
}

/**
 * Parse Google address_components (Geocoder) or Places API (New) addressComponents.
 * @param {Array<object>|null|undefined} components
 * @returns {AddressParts}
 */
export function parseAddressComponents(components) {
  const list = Array.isArray(components) ? components : []
  const streetNumber = readComponentName(findComponent(list, 'street_number'))
  const route = readComponentName(findComponent(list, 'route'))
  const street = [streetNumber, route].filter(Boolean).join(' ').trim()
  const city =
    readComponentName(findComponent(list, 'locality')) ||
    readComponentName(findComponent(list, 'postal_town')) ||
    readComponentName(findComponent(list, 'sublocality')) ||
    readComponentName(findComponent(list, 'administrative_area_level_3'))
  const state = readComponentName(findComponent(list, 'administrative_area_level_1'), { short: true })
  const zip = readComponentName(findComponent(list, 'postal_code'))
  const country = readComponentName(findComponent(list, 'country'), { short: true })

  return {
    street: street || undefined,
    city: city || undefined,
    state: state || undefined,
    zip: zip || undefined,
    country: country || undefined,
  }
}

/** Strip trailing US country suffix for a stable display key. */
export function stripUsCountrySuffix(address) {
  return String(address || '')
    .replace(/,?\s*(United States of America|United States|USA)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Prefer structured parts; otherwise use formatted address without country suffix.
 * @param {string} formatted
 * @param {AddressParts} [parts]
 */
export function canonicalFullAddress(formatted, parts = {}) {
  const { street, city, state, zip } = parts
  if (street && city && state && zip) {
    return [street, `${city}, ${state} ${zip}`.trim()].join(', ')
  }
  if (street && city && state) {
    return [street, `${city}, ${state}`.trim()].join(', ')
  }
  return stripUsCountrySuffix(formatted)
}

/** Places API (New) ids may be prefixed with `places/`. */
export function normalizeGooglePlaceId(placeId) {
  const raw = String(placeId || '').trim()
  if (!raw) return ''
  return raw.replace(/^places\//i, '')
}

export function placeIdsMatch(a, b) {
  const na = normalizeGooglePlaceId(a)
  const nb = normalizeGooglePlaceId(b)
  return Boolean(na && nb && na === nb)
}

export function googleMapsUrisMatch(a, b) {
  const ua = String(a || '').trim()
  const ub = String(b || '').trim()
  return Boolean(ua && ub && ua === ub)
}

/** Best-effort US parse from a Google formattedAddress (Discover / geocoder). */
export function parseFormattedUsAddress(address) {
  const cleaned = stripUsCountrySuffix(address)
  const match = cleaned.match(/^(.+),\s*([^,]+),\s*([A-Za-z]{2})\s+(\d{5})(?:-\d{4})?/)
  if (match) {
    return {
      street: match[1].trim(),
      city: match[2].trim(),
      state: match[3].trim().toUpperCase(),
      zip: match[4].trim(),
      country: 'USA',
    }
  }
  const zipMatch = cleaned.match(/\b(\d{5})(?:-\d{4})?\b/)
  if (zipMatch) {
    return { zip: zipMatch[1], country: 'USA' }
  }
  return {}
}

/** PostgREST / Postgres errors when a column is missing or not in the schema cache. */
export function isAccountSitesColumnError(err) {
  if (!err) return false
  const code = String(err.code || '')
  const msg = String(err.message || err.details || err.hint || '')
  if (code === 'PGRST204' || code === '42703') return true
  if (/could not find the .* column/i.test(msg)) return true
  if (/column .* does not exist/i.test(msg)) return true
  return false
}

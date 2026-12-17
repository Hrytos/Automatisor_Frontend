/**
 * Address helpers the Discover map uses in the browser. The answers about sites (askSites.js on
 * autodeploy-dev) run in the backend: backend/app/domain/discovery/ask_sites.py.
 */

const ZIP_RE = /\b(\d{5})(?:-\d{4})?\b/g

/** The ZIP of an address: its LAST 5-digit number (a house number can have 5 digits too). */
export function zipOfAddress(address) {
  const all = [...String(address || '').matchAll(ZIP_RE)]
  return all.length ? all.at(-1)[1] : ''
}

/** "4836|hickory|38141": house number, first word of the street, ZIP. '' when the address has no number. */
function streetKey(address) {
  const zip = zipOfAddress(address)
  for (const part of String(address || '').split(',')) {
    const m = part.trim().match(/^(\d+)[A-Za-z]?(?:-\d+)?\s+(?:(?:N|S|E|W|NE|NW|SE|SW|North|South|East|West)\.?\s+)?([A-Za-z0-9]+)/i)
    if (m) return zip ? `${m[1]}|${m[2].toLowerCase()}|${zip}` : ''
  }
  return ''
}

/**
 * A test for "is this one of our sites?": the same Google place, or the same
 * street address (number, street and ZIP), however the name is written.
 */
export function knownSiteTest(known = []) {
  const placeIds = new Set(known.map((s) => s.placeId).filter(Boolean))
  const streets = new Set(known.map((s) => streetKey(s.address)).filter(Boolean))
  return (site) => {
    const placeId = site.placeId || site.place_id
    if (placeId && placeIds.has(placeId)) return true
    const key = streetKey(site.address)
    return Boolean(key && streets.has(key))
  }
}


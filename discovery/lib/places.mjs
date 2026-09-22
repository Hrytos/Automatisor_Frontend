/**
 * Google Places Text Search — port of Python `google_places.py`.
 */

import { googleMapsKey } from './env.mjs'

const TEXT_SEARCH_URL = 'https://places.googleapis.com/v1/places:searchText'
const FIELD_MASK = [
  'places.id',
  'places.displayName',
  'places.formattedAddress',
  'places.location',
  'places.businessStatus',
  'places.types',
  'places.websiteUri',
  'places.googleMapsUri',
  'places.photos',
].join(',')

const METERS_PER_MILE = 1609.344
/** Places caps the locationBias circle at 50,000 m. */
const MAX_BIAS_METERS = 50_000

/**
 * The furthest we can actually reach — 31.07 miles.
 *
 * Asking for a wider circle does not widen it; Places silently clamps to
 * 50,000 m. Exported so the search bands stop where the reach stops instead of
 * walking out to a radius that fetches nothing new.
 */
export const MAX_BIAS_MILES = MAX_BIAS_METERS / METERS_PER_MILE

export async function searchPlaces(textQuery, { locationBias, maxResultCount = 20 } = {}) {
  const key = googleMapsKey()
  if (!key) throw new Error('Missing GOOGLE_MAPS_API_KEY (or VITE_GOOGLE_MAPS_API_KEY)')

  const res = await fetch(TEXT_SEARCH_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': key,
      'X-Goog-FieldMask': FIELD_MASK,
    },
    body: JSON.stringify({ textQuery, maxResultCount, ...(locationBias ? { locationBias } : {}) }),
  })
  const payload = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(payload?.error?.message || `Google Places failed (${res.status})`)
  return Array.isArray(payload.places) ? payload.places : []
}

export function compactPlace(place) {
  const loc = place.location || {}
  return {
    placeId: place.id || '',
    name: place.displayName?.text || '',
    address: place.formattedAddress || '',
    lat: typeof loc.latitude === 'number' ? loc.latitude : null,
    lng: typeof loc.longitude === 'number' ? loc.longitude : null,
    website: place.websiteUri || '',
    businessStatus: place.businessStatus || '',
    types: place.types || [],
    mapsUri: place.googleMapsUri || '',
    // A resource path like "places/<id>/photos/<ref>". The browser turns it
    // into an image URL; we never fetch the bytes server-side.
    photoName: place.photos?.[0]?.name || '',
  }
}

export function locationBias(origin, radiusMiles) {
  return {
    circle: {
      center: { latitude: origin.lat, longitude: origin.lng },
      radius: Math.min(radiusMiles * METERS_PER_MILE, MAX_BIAS_METERS),
    },
  }
}

/**
 * Straight-line miles between two pins.
 *
 * Not driving distance. Google's Routes API would give that, but it bills per
 * call and the pipeline measures every place it finds — about a hundred per
 * search, most of which are discarded moments later. Straight-line is free,
 * instant, and close enough to rank sites that are all within a few miles.
 */
export function haversineMiles(a, b) {
  const R = 3958.7613
  const toRad = (deg) => (deg * Math.PI) / 180
  const dLat = toRad(b.lat - a.lat)
  const dLng = toRad(b.lng - a.lng)
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2
  return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h))
}

export function zipOf(address) {
  const matches = String(address || '').match(/\b(\d{5})(?:-\d{4})?\b/g)
  return matches ? matches[matches.length - 1].slice(0, 5) : ''
}

function normalizeDomain(raw) {
  let value = String(raw || '').trim().toLowerCase()
  if (!value) return ''
  value = value.includes('://')
    ? (URL.canParse?.(value) ? new URL(value).hostname : value.split('://')[1].split('/')[0])
    : value.split('/')[0]
  value = value.split('@').pop().split(':')[0].replace(/^\.+|\.+$/g, '')
  if (value.startsWith('www.')) value = value.slice(4)
  return value.replace(/\.+/g, '.')
}

export function normalizeWebsite(raw) {
  const domain = normalizeDomain(raw)
  return domain ? `www.${domain}` : ''
}

/** Loose address key for "is this the same place as the input?". */
export function addressKey(address) {
  const text = String(address || '').toLowerCase()
  const zip = zipOf(text)
  const street = text
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return `${street} | ${zip}`
}

import { getGoogleMapsApiKey } from '../../lib/googleMaps.js'
import { isCompanyWebsite } from './companySites.js'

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
const MAX_BIAS_METERS = 50_000

export const MAX_BIAS_MILES = MAX_BIAS_METERS / METERS_PER_MILE

export async function searchPlaces(textQuery, { locationBias, maxResultCount = 20 } = {}) {
  const key = getGoogleMapsApiKey()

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

const PLACE_DETAILS_FIELDS = [
  'id',
  'displayName',
  'formattedAddress',
  'location',
  'viewport',
  'businessStatus',
  'types',
  'primaryType',
  'websiteUri',
  'googleMapsUri',
  'photos',
].join(',')

/**
 * One place by its Google id — what a click on the map gives us.
 * Returns the compact shape plus `primaryType` and `viewport` (for zooming to a city).
 */
export async function getPlaceDetails(placeId, { fields = PLACE_DETAILS_FIELDS } = {}) {
  const id = String(placeId || '').trim()
  if (!id) throw new Error('Missing place id.')
  const key = getGoogleMapsApiKey()
  const res = await fetch(`https://places.googleapis.com/v1/places/${encodeURIComponent(id)}`, {
    headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': fields },
  })
  const payload = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(payload?.error?.message || `Google Places failed (${res.status})`)
  const viewport = payload.viewport
  return {
    ...compactPlace(payload),
    primaryType: payload.primaryType || '',
    viewport:
      viewport?.low && viewport?.high
        ? {
            south: viewport.low.latitude,
            west: viewport.low.longitude,
            north: viewport.high.latitude,
            east: viewport.high.longitude,
          }
        : null,
  }
}

/**
 * Search-box suggestions, US only — the same list Google Maps shows as you type.
 * `sessionToken` groups the keystrokes and the final pick into one billed session.
 */
export async function autocompletePlaces(input, { sessionToken = '' } = {}) {
  const text = String(input || '').trim()
  if (!text) return []
  const key = getGoogleMapsApiKey()
  const res = await fetch('https://places.googleapis.com/v1/places:autocomplete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key },
    body: JSON.stringify({
      input: text,
      includedRegionCodes: ['us'],
      ...(sessionToken ? { sessionToken } : {}),
    }),
  })
  const payload = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(payload?.error?.message || `Google Places failed (${res.status})`)
  return (payload.suggestions || [])
    .map((s) => s.placePrediction)
    .filter((p) => p?.placeId)
    .map((p) => ({
      placeId: p.placeId,
      text: p.text?.text || '',
      main: p.structuredFormat?.mainText?.text || p.text?.text || '',
      secondary: p.structuredFormat?.secondaryText?.text || '',
    }))
}

/** Image URL for a Places photo name. Loading it is a billed Places Photo call. */
export function placePhotoUrl(photoName, { maxWidthPx = 480 } = {}) {
  if (!photoName) return ''
  return `https://places.googleapis.com/v1/${encodeURI(photoName)}/media?maxWidthPx=${maxWidthPx}&key=${encodeURIComponent(getGoogleMapsApiKey())}`
}

export function compactPlace(place) {
  const loc = place.location || {}
  return {
    placeId: place.id || '',
    name: place.displayName?.text || '',
    address: place.formattedAddress || '',
    lat: typeof loc.latitude === 'number' ? loc.latitude : null,
    lng: typeof loc.longitude === 'number' ? loc.longitude : null,
    // Only the company's own site. A Facebook, directory or website-builder page
    // (e.g. name.keeq.io) counts as no website, so the check finds the real one.
    website: isCompanyWebsite(place.websiteUri) ? place.websiteUri : '',
    businessStatus: place.businessStatus || '',
    types: place.types || [],
    mapsUri: place.googleMapsUri || '',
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

export function addressKey(address) {
  const text = String(address || '').toLowerCase()
  const zip = zipOf(text)
  const street = text
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return `${street} | ${zip}`
}

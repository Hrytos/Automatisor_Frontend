import { loadGoogleMaps } from '../../frontend/src/lib/googleMaps.js'
import { normalizeDomain, resolveAccountCompanyName } from '../../frontend/src/utils/domain.js'

const VALIDATION_THRESHOLD = 0.6
const ADDRESS_THRESHOLD = 0.6
const IDENTITY_THRESHOLD = 0.45

function text(value) {
  return String(value || '').trim()
}

function tokens(value) {
  return new Set(
    text(value)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .split(/\s+/)
      .filter(Boolean),
  )
}

function compactName(value) {
  return [...tokens(value)].join('')
}

function nameSimilarity(left, right) {
  const a = compactName(left)
  const b = compactName(right)
  if (!a || !b) return 0
  if (a === b || a.includes(b) || b.includes(a)) return 1
  const leftTokens = tokens(left)
  const rightTokens = tokens(right)
  const overlap = [...leftTokens].filter((token) => rightTokens.has(token)).length
  return overlap / Math.max(leftTokens.size, rightTokens.size)
}

function zipCode(value) {
  return text(value).match(/\b(\d{5})(?:-\d{4})?\b/)?.[1] || ''
}

function streetNumber(value) {
  return text(value).match(/\b(\d{1,6})\b/)?.[1] || ''
}

function addressSimilarity(left, right) {
  const a = tokens(left)
  const b = tokens(right)
  if (!a.size || !b.size) return 0
  const overlap = [...a].filter((token) => b.has(token)).length
  let score = overlap / Math.max(a.size, b.size)
  if (zipCode(left) && zipCode(left) === zipCode(right)) score += 0.15
  if (streetNumber(left) && streetNumber(right) && streetNumber(left) !== streetNumber(right)) {
    score = Math.min(score, 0.35)
  }
  return Math.min(score, 1)
}

function comparableDomain(value) {
  const domain = normalizeDomain(value)
  const labels = domain.split('.').filter(Boolean)
  return labels.length > 2 ? labels.slice(-2).join('.') : domain
}

function placeName(place) {
  const displayName = place?.displayName
  return text(typeof displayName === 'object' ? displayName?.text : displayName)
}

function placeWebsite(place) {
  return text(place?.websiteURI || place?.websiteUri || place?.website)
}

function compactPlace(place) {
  const location = place?.location
  return {
    placeId: text(place?.id),
    name: placeName(place),
    address: text(place?.formattedAddress),
    website: placeWebsite(place),
    businessStatus: text(place?.businessStatus),
    googleMapsUri: text(place?.googleMapsURI || place?.googleMapsUri),
    location:
      location && Number.isFinite(Number(location.lat)) && Number.isFinite(Number(location.lng))
        ? { lat: Number(location.lat), lng: Number(location.lng) }
        : null,
  }
}

function scorePlace({ companyName, domain, address }, place) {
  const compact = compactPlace(place)
  const nameScore = nameSimilarity(companyName, compact.name)
  const addressScore = addressSimilarity(address, compact.address)
  const domainMatch =
    Boolean(comparableDomain(domain)) &&
    comparableDomain(domain) === comparableDomain(compact.website)
  const domainScore = domainMatch ? 1 : 0
  const score = Math.min(
    1,
    nameScore * 0.3 + addressScore * 0.5 + domainScore * 0.2,
  )

  return {
    ...compact,
    score: Number(score.toFixed(3)),
    nameScore: Number(nameScore.toFixed(3)),
    addressScore: Number(addressScore.toFixed(3)),
    domainScore,
    domainMatch,
    reasons: [
      nameScore >= 0.75
        ? 'company name matches'
        : nameScore >= IDENTITY_THRESHOLD
          ? 'company name partially matches'
          : 'company name does not match closely',
      addressScore >= 0.75
        ? 'address matches'
        : addressScore >= ADDRESS_THRESHOLD
          ? 'address partially matches'
          : 'address does not match closely',
      compact.website ? (domainMatch ? 'domain matches' : 'domain differs') : 'no website returned',
    ],
  }
}

async function searchPlaces(companyName, address) {
  const google = await loadGoogleMaps()
  const placesLibrary = await google.maps.importLibrary('places')
  const Place = placesLibrary.Place || google.maps.places?.Place
  if (!Place?.searchByText) throw new Error('Google Places search is unavailable')

  const fields = [
    'displayName',
    'formattedAddress',
    'websiteURI',
    'businessStatus',
    'googleMapsURI',
    'location',
    'id',
  ]
  const results = new Map()
  for (const query of [`${companyName} ${address}`, `${address} ${companyName}`]) {
    const response = await Place.searchByText({ textQuery: query, fields, maxResultCount: 5 })
    for (const place of response?.places || []) {
      const key = text(place?.id) || `${placeName(place)}|${place?.formattedAddress || ''}`
      results.set(key, place)
    }
  }
  return [...results.values()]
}

export async function validateFacilityAddress({ accountName, accountDomain, address, overrideReason = '' }) {
  const companyName = resolveAccountCompanyName({ name: accountName, domain: accountDomain })
  const input = {
    companyName,
    domain: normalizeDomain(accountDomain),
    address: text(address),
  }

  if (!input.companyName || !input.domain || !input.address) {
    return {
      status: 'unavailable',
      reason: 'A company/domain and complete address are required for validation.',
      input,
      candidates: [],
    }
  }

  try {
    const candidates = (await searchPlaces(input.companyName, input.address))
      .map((place) => scorePlace(input, place))
      .sort((left, right) => right.score - left.score)
    const best = candidates[0] || null
    const identitySignal = best && (best.nameScore >= IDENTITY_THRESHOLD || best.domainScore > 0)
    const validated = Boolean(
      best && best.score >= VALIDATION_THRESHOLD && best.addressScore >= ADDRESS_THRESHOLD && identitySignal,
    )

    if (validated) {
      return {
        status: 'validated',
        reason: 'The company, domain, and address passed validation.',
        input,
        bestMatch: best,
        candidates,
      }
    }

    if (text(overrideReason)) {
      return {
        status: 'overridden',
        reason: text(overrideReason),
        warning: 'The address was not independently verified; the user explicitly provided a reason to continue.',
        input,
        bestMatch: best,
        candidates,
      }
    }

    return {
      status: 'needs_correction',
      reason: best
        ? 'The address exists or has a nearby candidate, but the account could not be confidently matched to it.'
        : 'No Google Places candidate matched this account and address.',
      input,
      bestMatch: best,
      candidates,
    }
  } catch (error) {
    return {
      status: 'unavailable',
      reason: error?.message || 'Google Places validation is temporarily unavailable.',
      input,
      candidates: [],
    }
  }
}

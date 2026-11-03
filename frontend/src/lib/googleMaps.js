let googleMapsPromise = null

export function getGoogleMapsApiKey() {
  const key = String(import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '').trim()
  if (!key) {
    throw new Error('Missing VITE_GOOGLE_MAPS_API_KEY in .env.local (restart Vite after adding it)')
  }
  return key
}

/**
 * Load Maps JS via the modern bootstrap loader (importLibrary).
 * Required for Places API (New) / PlaceAutocompleteElement.
 */
export function loadGoogleMaps() {
  if (typeof window !== 'undefined' && window.google?.maps?.importLibrary) {
    return Promise.resolve(window.google)
  }

  if (!googleMapsPromise) {
    googleMapsPromise = new Promise((resolve, reject) => {
      let key
      try {
        key = getGoogleMapsApiKey()
      } catch (err) {
        reject(err)
        return
      }

      const existing = document.querySelector('script[data-abm-google-maps="bootstrap"]')
      if (existing) {
        const started = Date.now()
        const wait = () => {
          if (window.google?.maps?.importLibrary) {
            resolve(window.google)
            return
          }
          if (Date.now() - started > 10000) {
            reject(new Error('Timed out loading Google Maps'))
            return
          }
          window.setTimeout(wait, 50)
        }
        wait()
        return
      }

      const googleNS = (window.google = window.google || {})
      const mapsNS = (googleNS.maps = googleNS.maps || {})
      const bootstrapCallback = '__abmIb__'
      const requestedLibraries = new Set(['places', 'maps', 'geocoding', 'marker'])
      let bootstrapPromise = null

      const ensureBootstrap = () => {
        if (bootstrapPromise) return bootstrapPromise
        bootstrapPromise = new Promise((innerResolve, innerReject) => {
          const script = document.createElement('script')
          const params = new URLSearchParams()
          params.set('key', key)
          params.set('v', 'weekly')
          params.set('loading', 'async')
          params.set('libraries', Array.from(requestedLibraries).join(','))
          params.set('callback', `google.maps.${bootstrapCallback}`)
          script.src = `https://maps.googleapis.com/maps/api/js?${params.toString()}`
          script.async = true
          script.defer = true
          script.dataset.abmGoogleMaps = 'bootstrap'
          mapsNS[bootstrapCallback] = () => innerResolve(window.google)
          script.onerror = () => innerReject(new Error('Could not load Google Maps'))
          document.head.appendChild(script)
        })
        return bootstrapPromise
      }

      mapsNS.importLibrary =
        mapsNS.importLibrary ||
        ((libraryName, ...args) => {
          requestedLibraries.add(libraryName)
          return ensureBootstrap().then(() => mapsNS.importLibrary(libraryName, ...args))
        })

      mapsNS
        .importLibrary('places')
        .then(() => resolve(window.google))
        .catch((err) => reject(err || new Error('Could not load Google Maps Places')))
    })
  }

  return googleMapsPromise
}

export function buildGoogleMapsSearchLink(address) {
  const q = String(address || '').trim()
  if (!q) return ''
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`
}

/** Canonical Maps link for a place id (Geocoder or Places). */
export function buildGoogleMapsUriFromPlaceId(placeId) {
  const id = String(placeId || '')
    .trim()
    .replace(/^places\//i, '')
  if (!id) return ''
  return `https://www.google.com/maps/search/?api=1&query_place_id=${encodeURIComponent(id)}`
}

/**
 * Prefer API-provided URI, then place id, then address search.
 * @param {{ googleMapsUri?: string, placeId?: string, address?: string }} opts
 */
export function resolveGoogleMapsUri({ googleMapsUri, placeId, address } = {}) {
  const direct = String(googleMapsUri || '').trim()
  if (direct) return direct
  const fromPlace = buildGoogleMapsUriFromPlaceId(placeId)
  if (fromPlace) return fromPlace
  return buildGoogleMapsSearchLink(address)
}

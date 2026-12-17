import { useEffect, useRef, useState } from 'react'
import { Typography } from 'antd'
import { loadGoogleMaps, resolveGoogleMapsUri } from './lib/googleMaps.js'
import { canonicalFullAddress, parseAddressComponents } from './utils/placeAddress.js'

const { Text } = Typography

const DEFAULT_CENTER = { lat: 41.6986, lng: -88.0684 } // Bolingbrook IL — same default as Automatisor

function latLngParts(location) {
  if (!location) return null
  const lat = typeof location.lat === 'function' ? location.lat() : location.lat
  const lng = typeof location.lng === 'function' ? location.lng() : location.lng
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null
  return { lat, lng }
}

/**
 * Places API (New) PlaceAutocompleteElement + map pin for Add Facility.
 * onResolved({ full_address, place_id, displayName, lat, lng, google_map_url, street, city, state, zip, country })
 */
function GoogleAddressPicker({ onResolved, onInputChange, seedAddress = '' }) {
  const hostRef = useRef(null)
  const mapNodeRef = useRef(null)
  const mapRef = useRef(null)
  const markerRef = useRef(null)
  const geocoderRef = useRef(null)
  const autocompleteRef = useRef(null)
  const geocodeAddressRef = useRef(null)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState(null)

  useEffect(() => {
    let active = true

    ;(async () => {
      try {
        const google = await loadGoogleMaps()
        if (!active || !hostRef.current || !mapNodeRef.current) return

        const [mapsLib, placesLib, geocodingLib] = await Promise.all([
          google.maps.importLibrary('maps'),
          google.maps.importLibrary('places'),
          google.maps.importLibrary('geocoding'),
        ])

        const MapCtor = mapsLib.Map || google.maps.Map
        const MarkerCtor = google.maps.Marker
        const GeocoderCtor = geocodingLib.Geocoder || google.maps.Geocoder
        const PlaceAutocompleteCtor =
          placesLib.PlaceAutocompleteElement || google.maps.places?.PlaceAutocompleteElement

        if (!MapCtor || !MarkerCtor || !GeocoderCtor) {
          throw new Error('Google Maps libraries did not load correctly')
        }
        if (!PlaceAutocompleteCtor) {
          throw new Error(
            'Places API (New) is unavailable. Enable "Places API (New)" for this Google Cloud project.',
          )
        }

        geocoderRef.current = new GeocoderCtor()
        const map = new MapCtor(mapNodeRef.current, {
          center: DEFAULT_CENTER,
          zoom: 12,
          mapTypeId: 'hybrid',
          streetViewControl: false,
          fullscreenControl: false,
          mapTypeControl: false,
        })
        const marker = new MarkerCtor({
          map,
          position: DEFAULT_CENTER,
          draggable: true,
        })
        mapRef.current = map
        markerRef.current = marker

        const publish = ({
          full_address,
          place_id,
          displayName,
          location,
          google_maps_uri,
          addressComponents,
        }) => {
          const coords = latLngParts(location)
          if (!coords || !full_address) return
          marker.setPosition(coords)
          map.panTo(coords)
          map.setZoom(17)
          const parts = parseAddressComponents(addressComponents)
          const canonical = canonicalFullAddress(full_address, parts)
          const next = {
            full_address: canonical,
            place_id: place_id || null,
            displayName: displayName ? String(displayName).trim() : null,
            lat: coords.lat,
            lng: coords.lng,
            google_map_url: resolveGoogleMapsUri({
              googleMapsUri: google_maps_uri,
              placeId: place_id,
              address: canonical,
            }),
            ...parts,
          }
          onInputChange?.(canonical)
          onResolved?.(next)
        }

        const placeAutocomplete = new PlaceAutocompleteCtor({
          includedRegionCodes: ['us'],
          requestedRegion: 'us',
          requestedLanguage: 'en',
        })
        placeAutocomplete.setAttribute('placeholder', 'Start typing a facility address')
        placeAutocomplete.className = 'place-autocomplete-host-element'
        hostRef.current.innerHTML = ''
        hostRef.current.appendChild(placeAutocomplete)
        autocompleteRef.current = placeAutocomplete

        placeAutocomplete.addEventListener('input', () => {
          onInputChange?.(placeAutocomplete.value || '')
          onResolved?.(null)
        })

        placeAutocomplete.addEventListener('gmp-select', async (event) => {
          try {
            const placePrediction =
              event.placePrediction || event.detail?.placePrediction || event.detail?.prediction
            if (!placePrediction?.toPlace) {
              setError('Pick an address from the suggestions list')
              return
            }
            const place = placePrediction.toPlace()
            await place.fetchFields({
              fields: [
                'displayName',
                'formattedAddress',
                'addressComponents',
                'googleMapsURI',
                'location',
                'id',
              ],
            })
            if (!place.location) {
              setError('Pick an address from the suggestions list')
              return
            }
            setError(null)
            const displayName = place.displayName?.text || place.displayName || ''
            const full_address = place.formattedAddress || displayName || ''
            try {
              placeAutocomplete.value = full_address
            } catch {
              // Some hosts reject value assignment
            }
            publish({
              full_address,
              place_id: place.id || null,
              displayName,
              location: place.location,
              google_maps_uri: place.googleMapsURI || place.googleMapsUri || '',
              addressComponents: place.addressComponents,
            })
          } catch (err) {
            console.error(err)
            setError(err.message || 'Could not resolve that place')
          }
        })

        geocodeAddressRef.current = async (address) => {
          const geocoder = geocoderRef.current
          const query = String(address || '').trim()
          if (!geocoder || !query) return
          const result = await geocoder.geocode({ address: query })
          const top = result.results?.[0]
          if (!top?.geometry?.location) throw new Error('Could not place that address on the map')
          try {
            placeAutocomplete.value = top.formatted_address || query
          } catch {
            // ignore
          }
          publish({
            full_address: top.formatted_address || query,
            place_id: top.place_id || null,
            location: top.geometry.location,
            addressComponents: top.address_components,
          })
        }

        const reverseGeocode = async (latLng) => {
          const geocoder = geocoderRef.current
          if (!geocoder) throw new Error('Geocoder is not ready')
          const result = await geocoder.geocode({ location: latLng })
          const top = result.results?.[0]
          if (!top?.geometry?.location) throw new Error('Could not resolve that pin location')
          const full_address = top.formatted_address || ''
          try {
            placeAutocomplete.value = full_address
          } catch {
            // ignore
          }
          publish({
            full_address,
            place_id: top.place_id || null,
            location: top.geometry.location,
            addressComponents: top.address_components,
          })
        }

        marker.addListener('dragend', async () => {
          try {
            await reverseGeocode(marker.getPosition())
            setError(null)
          } catch (err) {
            setError(err.message || 'Could not resolve that pin location')
          }
        })

        map.addListener('click', async (event) => {
          try {
            marker.setPosition(event.latLng)
            await reverseGeocode(event.latLng)
            setError(null)
          } catch (err) {
            setError(err.message || 'Could not resolve that pin location')
          }
        })

        if (active) setReady(true)
      } catch (err) {
        console.error(err)
        if (active) setError(err.message || 'Google Maps failed to load')
      }
    })()

    return () => {
      active = false
      if (hostRef.current) hostRef.current.innerHTML = ''
      autocompleteRef.current = null
    }
  }, [onInputChange, onResolved])

  useEffect(() => {
    const query = String(seedAddress || '').trim()
    if (!ready || !query) return undefined
    let cancelled = false
    geocodeAddressRef.current?.(query).catch((err) => {
      if (!cancelled) setError(err.message || 'Could not place that address on the map')
    })
    return () => {
      cancelled = true
    }
  }, [ready, seedAddress])

  return (
    <div>
      <div
        ref={hostRef}
        className={`place-autocomplete-mount${ready ? '' : ' place-autocomplete-mount-loading'}`}
      />
      {error && (
        <Text type="danger" style={{ display: 'block', marginTop: 8, fontSize: 12 }}>
          {error}
        </Text>
      )}
      {!ready && !error && (
        <Text type="secondary" style={{ display: 'block', marginTop: 8, fontSize: 12 }}>
          Loading Google Maps…
        </Text>
      )}
      <div
        ref={mapNodeRef}
        style={{
          width: '100%',
          height: 220,
          marginTop: 12,
          borderRadius: 8,
          overflow: 'hidden',
          border: '1px solid #D0D0D0',
          background: '#f5f5f5',
        }}
      />
    </div>
  )
}

export default GoogleAddressPicker

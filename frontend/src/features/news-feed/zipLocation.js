/**
 * US zip code → map point, from public/data/us-zip-centroids.json
 * (Census Bureau 2023 ZCTA centroids, `{ "63376": [lat, lon] }`).
 * The file is fetched once, only when the News feed page needs it.
 *
 * A zip with no centroid (PO box and business zips such as 30301) falls back to the
 * average point of the zips that share its first three digits.
 */

let loading = null

function loadCentroids() {
  if (!loading) {
    loading = fetch('/data/us-zip-centroids.json')
      .then((res) => {
        if (!res.ok) throw new Error(`Zip code data failed to load (${res.status})`)
        return res.json()
      })
      .then((points) => {
        const sums = new Map()
        for (const [zip, [lat, lon]] of Object.entries(points)) {
          const key = zip.slice(0, 3)
          const sum = sums.get(key) || { lat: 0, lon: 0, count: 0 }
          sum.lat += lat
          sum.lon += lon
          sum.count += 1
          sums.set(key, sum)
        }
        const byPrefix = new Map(
          [...sums].map(([key, s]) => [key, [s.lat / s.count, s.lon / s.count]]),
        )
        return { points, byPrefix }
      })
      .catch((err) => {
        loading = null
        throw err
      })
  }
  return loading
}

/**
 * The US zip code in a value ("84116", "84116-1234", "UT 84116"), or ''. Five digits that are part of a
 * longer number are not a zip: India's PIN 110092 is not read as zip 11009 (that put Delhi users in New York).
 */
export function cleanZip(value) {
  const match = String(value ?? '').match(/(?<!\d)\d{5}(?!\d)/)
  return match ? match[0] : ''
}

/** Returns a function zip → { lat, lon, approximate } | null. */
export async function zipLocator() {
  const { points, byPrefix } = await loadCentroids()
  return (value) => {
    const zip = cleanZip(value)
    if (!zip) return null
    const exact = points[zip]
    if (exact) return { lat: exact[0], lon: exact[1], approximate: false }
    const near = byPrefix.get(zip.slice(0, 3))
    return near ? { lat: near[0], lon: near[1], approximate: true } : null
  }
}

/** Great-circle distance in miles. */
export function milesBetween(a, b) {
  const rad = (d) => (d * Math.PI) / 180
  const dLat = rad(b.lat - a.lat)
  const dLon = rad(b.lon - a.lon)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2
  return 3958.8 * 2 * Math.asin(Math.sqrt(h))
}

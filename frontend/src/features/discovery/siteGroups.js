/**
 * Groups the map's sites by state and by city, so the map can show one count
 * bubble per group instead of thousands of pins.
 *
 * - Zoomed out: one bubble per state.
 * - Mid zoom: one bubble per city (a city with one site is a plain pin).
 * - Zoomed in: the pins themselves, only the ones on screen.
 *
 * A bubble sits at the average position of its sites, so it lands where the
 * sites are, not at the middle of the state.
 */

/** Below this zoom the map shows state bubbles. */
export const CITY_ZOOM = 7
/** From this zoom the map shows pins. */
export const PIN_ZOOM = 11

/** The state group for sites whose state could not be read. */
export const UNKNOWN_STATE_KEY = 's:?'

const STATE_IN_ADDRESS = /,\s*([A-Z]{2})\s+\d{5}(?:-\d{4})?\b/

function stateOf(site) {
  const state = String(site.state || '').trim().toUpperCase()
  if (/^[A-Z]{2}$/.test(state)) return state
  return String(site.address || '').match(STATE_IN_ADDRESS)?.[1] || ''
}

function titleCase(text) {
  return text.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())
}

function addToGroup(groups, key, label, site) {
  let group = groups.get(key)
  if (!group) {
    group = { key, label, count: 0, latSum: 0, lngSum: 0, north: -90, south: 90, east: -180, west: 180, sites: [] }
    groups.set(key, group)
  }
  group.count += 1
  group.latSum += site.lat
  group.lngSum += site.lng
  group.north = Math.max(group.north, site.lat)
  group.south = Math.min(group.south, site.lat)
  group.east = Math.max(group.east, site.lng)
  group.west = Math.min(group.west, site.lng)
  group.sites.push(site)
}

function finish(groups) {
  return [...groups.values()].map(({ latSum, lngSum, north, south, east, west, ...group }) => ({
    ...group,
    lat: latSum / group.count,
    lng: lngSum / group.count,
    bounds: { north, south, east, west },
  }))
}

export function groupSites(sites) {
  const states = new Map()
  const cities = new Map()
  for (const site of sites) {
    const state = stateOf(site)
    const city = String(site.city || '').trim()
    addToGroup(states, state ? `s:${state}` : UNKNOWN_STATE_KEY, state || 'Other', site)
    const cityKey = `c:${state}|${city.toLowerCase()}`
    addToGroup(cities, cityKey, city ? `${titleCase(city)}${state ? `, ${state}` : ''}` : state || 'Other', site)
  }
  return { states: finish(states), cities: finish(cities) }
}

/** Which layer to draw at a zoom level. */
export function layerForZoom(zoom) {
  if (zoom < CITY_ZOOM) return 'states'
  if (zoom < PIN_ZOOM) return 'cities'
  return 'pins'
}

/**
 * Bubble radius in pixels. Grows with the count, but stays small, so the map's
 * own place names around it stay readable.
 */
export function bubbleRadius(count) {
  return Math.min(20, 9 + Math.sqrt(count) * 0.75)
}

/** Light to dark orange. Dark text on the light shades, white on the dark. */
const SHADES = [
  { fill: '#fed7aa', text: '#7c2d12' },
  { fill: '#fdba74', text: '#7c2d12' },
  { fill: '#fb923c', text: '#ffffff' },
  { fill: '#ea580c', text: '#ffffff' },
  { fill: '#c2410c', text: '#ffffff' },
  { fill: '#9a3412', text: '#ffffff' },
]

/**
 * Returns count → shade, so the group with the most sites in this layer is the
 * darkest. Square-root scale: a few big groups would otherwise leave all the
 * others pale, and a log scale makes almost everything dark.
 */
export function shadeScale(groups) {
  const max = Math.max(2, ...groups.map((g) => g.count))
  return (count) => {
    const share = Math.sqrt(Math.max(0, count) / max)
    return SHADES[Math.min(SHADES.length - 1, Math.floor(share * SHADES.length))]
  }
}

/** Pins closer than this on screen (in pixels) would cover each other. A pin is 18 × 24 px. */
export const OVERLAP_PX = 22
/** From this zoom only sites at the same spot are merged (closer than SAME_SPOT_PX). */
export const MAX_MERGE_ZOOM = 18
/** Sites this close at the deepest zoom share one spot (the same building): they never separate. */
export const SAME_SPOT_PX = 6

/** A position on the Google Maps world grid, in pixels at this zoom. */
function worldPixels(lat, lng, zoom) {
  const size = 256 * 2 ** zoom
  const sin = Math.min(Math.max(Math.sin((lat * Math.PI) / 180), -0.9999), 0.9999)
  return {
    x: ((lng + 180) / 360) * size,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * size,
  }
}

/**
 * Sites whose pins would cover each other at this zoom, merged into one
 * group. A site with no close neighbour is a group of one (drawn as a pin).
 * Sites are taken in a fixed order, so the same zoom always gives the same
 * groups. Each group: { key, count, sites, lat, lng, bounds, label }.
 */
export function mergeOverlappingPins(sites, zoom, { px = OVERLAP_PX } = {}) {
  const ordered = [...sites].sort((a, b) => String(a.siteId).localeCompare(String(b.siteId)))
  // Zoomed all the way in, only sites at the same spot stay merged.
  if (zoom >= MAX_MERGE_ZOOM) px = SAME_SPOT_PX
  const cells = new Map()
  const groups = []
  for (const site of ordered) {
    const p = worldPixels(site.lat, site.lng, zoom)
    const cx = Math.floor(p.x / px)
    const cy = Math.floor(p.y / px)
    let home = null
    for (let dx = -1; dx <= 1 && !home; dx += 1) {
      for (let dy = -1; dy <= 1 && !home; dy += 1) {
        for (const group of cells.get(`${cx + dx},${cy + dy}`) || []) {
          if (Math.hypot(group.x - p.x, group.y - p.y) < px) {
            home = group
            break
          }
        }
      }
    }
    if (!home) {
      home = { x: p.x, y: p.y, sites: [] }
      groups.push(home)
      const cell = `${cx},${cy}`
      cells.set(cell, [...(cells.get(cell) || []), home])
    }
    home.sites.push(site)
  }
  return groups.map(({ sites: members }) => {
    if (members.length === 1) return singleGroup(members[0])
    const lats = members.map((s) => s.lat)
    const lngs = members.map((s) => s.lng)
    return {
      key: `o:${members[0].siteId}`,
      count: members.length,
      sites: members,
      lat: lats.reduce((a, b) => a + b, 0) / members.length,
      lng: lngs.reduce((a, b) => a + b, 0) / members.length,
      bounds: { north: Math.max(...lats), south: Math.min(...lats), east: Math.max(...lngs), west: Math.min(...lngs) },
      label: members.map((s) => s.name).join(', '),
    }
  })
}

function singleGroup(site) {
  return {
    key: `p:${site.siteId}`,
    count: 1,
    sites: [site],
    lat: site.lat,
    lng: site.lng,
    bounds: { north: site.lat, south: site.lat, east: site.lng, west: site.lng },
    label: site.name,
  }
}

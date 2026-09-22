/**
 * The shortlist a user builds while discovering — "Add to Facilities".
 *
 * Kept as one JSON file next to the sessions, for the same reason: it stands
 * in for a table the main app already has. One entry is one row, snake_case,
 * so porting is a swap of the read and write rather than a reshape.
 *
 * Adding the same site twice is a no-op, not an error — a user clicking the
 * button again means "make sure this is on my list".
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const FILE = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'outputs', 'facilities.json')

function readAll() {
  try {
    const rows = JSON.parse(readFileSync(FILE, 'utf8'))
    return Array.isArray(rows) ? rows : []
  } catch {
    return []
  }
}

/** Same building, however it was found. */
function keyOf(row) {
  return (
    String(row.place_id || '').trim() ||
    `${String(row.name || '').toLowerCase().trim()}|${String(row.address || '').toLowerCase().trim()}`
  )
}

export function listFacilities() {
  return readAll()
}

export function addFacility(site, source = {}) {
  const row = {
    place_id: site.placeId || '',
    name: String(site.name || '').trim(),
    address: String(site.address || '').trim(),
    zip: site.zip || '',
    lat: typeof site.lat === 'number' ? site.lat : null,
    lng: typeof site.lng === 'number' ? site.lng : null,
    website: site.website || '',
    maps_uri: site.mapsUri || '',
    site_type: site.siteType || '',
    submarket: site.submarket || '',
    distance_miles: typeof site.distanceMiles === 'number' ? site.distanceMiles : null,
    reason: site.reason || '',
    found_by: source.kind || '',
    found_near: source.near || '',
    added_at: new Date().toISOString(),
  }
  if (!row.name || !row.address) throw new Error('A facility needs a name and an address')

  const rows = readAll()
  const key = keyOf(row)
  if (rows.some((existing) => keyOf(existing) === key)) {
    return { added: false, total: rows.length }
  }

  rows.push(row)
  mkdirSync(dirname(FILE), { recursive: true })
  writeFileSync(FILE, `${JSON.stringify(rows, null, 2)}\n`)
  return { added: true, total: rows.length }
}

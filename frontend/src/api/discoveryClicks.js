/**
 * Record a click on the Discover map in `discovery_click`, for later analysis
 * (scripts/migrate_discovery_click.sql). Every click is one row. Runs in the
 * background: it never slows the map and never shows an error.
 */
import { apiPost } from '../lib/apiClient.js'

/**
 * @param {object} click
 * @param {string} click.address  full address; split into street, city, state, zip, country
 * @param {object} [click.parts]  address parts already known (they win over the split)
 */
export function recordDiscoveryClick({ address = '', parts = {}, lat, lng, placeId = '', name = '' }) {
  void apiPost('/discovery-map/record-click', { address, parts, lat, lng, placeId, name }).catch(() => {
    // Analysis only: a lost click is fine.
  })
}

import { apiJob } from '../../lib/apiClient.js'

/**
 * "Find more warehouses" on the map: up to `limit` new warehouses inside one ZIP
 * (backend /discovery/zip-sites). The backend skips the sites we already have. `onSite`
 * gets each warehouse as soon as its check passes, so the map can show it at once.
 * Resolves to { zip, sites }, at most `limit`.
 * A `skip` option is ignored: the backend uses its own list of our sites.
 */
export async function findZipSites(zip, { limit = 10, onSite, onProgress } = {}) {
  const sent = new Set()
  const passOn = (sites) => {
    for (const site of sites || []) {
      if (!site?.placeId || sent.has(site.placeId)) continue
      sent.add(site.placeId)
      onSite?.(site)
    }
  }
  const result = await apiJob(
    '/discovery/zip-sites',
    { zipCode: String(zip || '').trim(), limit },
    {
      intervalMs: 1500,
      onProgress: (progress) => {
        passOn(progress?.sites)
        onProgress?.(progress)
      },
    },
  )
  // Sites that passed after the last progress poll.
  passOn(result?.sites)
  return result
}

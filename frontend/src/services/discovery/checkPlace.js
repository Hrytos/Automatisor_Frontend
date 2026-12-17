/**
 * "Is this a warehouse?" for one place someone clicked on the map.
 *
 * The fact-checked check runs in the backend (/discovery/check-place): the verdict, tags and
 * description are written only from facts whose quotes were found on pages read with Exa.
 *
 * Result `status`:
 *   'warehouse'      confirmed from the pages
 *   'not_warehouse'  the pages show it is something else
 *   'unconfirmed'    no page backs what the company does here (never saved)
 *   'unknown'        the check failed (`failed: true`, never saved)
 */
import { apiJob } from '../../lib/apiClient.js'
import { getPlaceDetails } from './places.js'

/**
 * Full check for a place id. Pass `place` when the details are already loaded.
 * `failed: true` means the web check errored, so the result must not be saved.
 */
export async function checkPlace(placeId, { place: known = null } = {}) {
  const place = known || (await getPlaceDetails(placeId))
  try {
    const result = await apiJob('/discovery/check-place', {
      place: {
        name: place.name,
        website: place.website || '',
        address: place.address,
        mapsUri: place.mapsUri,
        primaryType: place.primaryType || '',
      },
    })
    return { ...result, place }
  } catch {
    return {
      status: 'unknown',
      failed: true,
      reason: 'The warehouse check did not finish. Try again in a moment.',
      facilityTypes: [],
      sources: [],
      place,
    }
  }
}

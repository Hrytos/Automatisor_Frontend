/**
 * Find a company's website from its name and a place, the way Discover decides it
 * (backend /account-checks/company-website): a matching Google Maps listing first, then
 * a web search that is trusted only when sure, name-matching and reachable.
 *
 * Returns { domain, sure, source: 'google' | 'search' | 'none' }. When `sure` is false the
 * caller asks the user, with `domain` filled in as the suggestion. Answers are kept for the
 * session, so a second click does not search again.
 */
import { apiPost } from '../lib/apiClient.js'

const found = new Map()

export async function findCompanyWebsite({ name, place = '' }) {
  const key = `${String(name || '').toLowerCase()}|${String(place).toLowerCase()}`
  if (found.has(key)) return found.get(key)
  const answer = apiPost('/account-checks/company-website', { name, place }).catch((err) => {
    console.warn('[company website] lookup failed', err)
    return { domain: '', sure: false, source: 'none' }
  })
  found.set(key, answer)
  // A failed search may work later: forget answers with no domain.
  answer.then((a) => !a?.domain && found.delete(key))
  return answer
}

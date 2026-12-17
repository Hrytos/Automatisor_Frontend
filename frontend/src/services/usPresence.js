/**
 * Add account: does the company run physical sites in the United States? The site search
 * finds US warehouses only, so a company with none is told so, and no site search runs for it.
 * One web search in the backend (/account-checks/us-presence). Only a 'no' stops the add.
 * Answers are kept for the session.
 */
import { apiPost } from '../lib/apiClient.js'

const answers = new Map()

/**
 * `{ usSites: 'yes' | 'no' | 'unknown', hqCountry, reason, searched }` for a company.
 * Never throws: a failed search is 'unknown'.
 */
export async function checkUsPresence(name, domain) {
  const key = String(domain || '').toLowerCase()
  if (!key) return { usSites: 'unknown', hqCountry: '', reason: '', searched: false }
  if (answers.has(key)) return answers.get(key)
  const job = apiPost('/account-checks/us-presence', { name, domain: key }).catch((err) => {
    console.warn('[accounts] US check', key, err)
    return { usSites: 'unknown', hqCountry: '', reason: '', searched: true }
  })
  answers.set(key, job)
  return job
}

/** The line shown when a company has no US sites (short and positive: more regions are coming). */
export const NOT_US_LINE = "We're focused on US facilities for now, and more regions are coming soon."

export function notUsMessage(domain) {
  return `${domain} doesn't have facilities in the US. ${NOT_US_LINE}`
}

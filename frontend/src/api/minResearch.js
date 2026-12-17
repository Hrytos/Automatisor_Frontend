import { apiPost } from '../lib/apiClient.js'

/**
 * Minimum research: what the news says about a site and its company, before any deep research.
 * Returns [{ level: 'site' | 'company', category, subType, value, status, text, date, url, title, articles }],
 * newest first (backend /min-research/load).
 */
export async function loadMinResearch({ accountId, siteId = '' } = {}) {
  if (!accountId) return []
  return (await apiPost('/min-research/load', { accountId, siteId })) || []
}

const words = (value) => String(value || '').replace(/_/g, ' ')

/** The facts as plain lines for the AI chat. At most `limit` facts, site facts first. */
export function formatMinResearch(facts, { limit = 60 } = {}) {
  const ordered = [...facts.filter((f) => f.level === 'site'), ...facts.filter((f) => f.level === 'company')].slice(
    0,
    limit,
  )
  return ordered
    .map((f) => {
      const value = f.value && !['other', 'unknown'].includes(f.value) ? `: ${words(f.value)}` : ''
      const head = `${f.category} / ${words(f.subType)}${value}`
      const when = [
        f.status && f.status !== 'unknown' ? words(f.status) : '',
        f.date,
        f.articles > 1 ? `in ${f.articles} articles` : '',
      ]
        .filter(Boolean)
        .join(', ')
      const about = f.level === 'site' ? 'this site' : 'the company'
      return `- [${about}] ${head}${when ? ` (${when})` : ''}. ${f.text}${f.url ? ` Source: ${f.url}` : ''}`
    })
    .join('\n')
}

/**
 * News sources. Both return the same article shape:
 *   { url, title, source, date (YYYY-MM-DD), publishedAt (ISO), text, image, via }
 *
 * Exa returns the article text. Google News RSS is free and fresh but returns
 * only a headline and a redirect link, so its articles have no text or usable
 * url until `resolveWithExa` finds the real page.
 */
import { addDays, hostOf, titleSimilarity } from './util.mjs'

const EXA_URL = 'https://api.exa.ai/search'
const TEXT_CHARS = 3500

// Keys: EXA_API_KEYS (comma separated) or EXA_API_KEY. When a key is out of credit the next one is used, as
// vite.config.js does; the run stops only when every key is spent.
let exaKeyIndex = 0
function exaKeys() {
  return String(process.env.EXA_API_KEYS || process.env.EXA_API_KEY || '')
    .replace(/^"|"$/g, '')
    .split(',')
    .map((key) => key.trim())
    .filter(Boolean)
}

/** POST to an Exa endpoint. Out of credit (401, 402, 403, or 429 about credits): next key. 429 and 5xx: retried. */
async function exaPost(url, body, retries = 2) {
  const keys = exaKeys()
  if (!keys.length) throw new Error('Missing EXA_API_KEYS or EXA_API_KEY in the repo .env')
  for (let attempt = 0; ; ) {
    const index = exaKeyIndex
    if (index >= keys.length) throw new Error('Exa failed: every key in EXA_API_KEYS is out of credit')
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'x-api-key': keys[index], 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (res.ok) return res.json()
    const detail = (await res.text()).slice(0, 200)
    if ([401, 402, 403].includes(res.status) || (res.status === 429 && /credit/i.test(detail))) {
      if (exaKeyIndex === index) exaKeyIndex += 1 // another request may have moved on already
      continue
    }
    const retryable = res.status === 429 || res.status >= 500
    if (!retryable || attempt >= retries) throw new Error(`Exa failed (${res.status}): ${detail}`)
    await new Promise((done) => setTimeout(done, 1500 * 2 ** attempt))
    attempt += 1
  }
}

const exaRequest = (body, retries) => exaPost(EXA_URL, body, retries)

/**
 * The link people can open. Browsers turn http into https, so the link is stored as https. ArcaMax's numbered
 * mirrors (ec4.arcamax.com) serve an empty page over https: the same path on www.arcamax.com works (2026-12-03).
 */
export function openableUrl(url) {
  const u = String(url || '').trim()
  const mirror = u.match(/^https?:\/\/ec\d+\.arcamax\.com(\/.*)?$/i)
  if (mirror) return `https://www.arcamax.com${mirror[1] || '/'}`
  return u.replace(/^http:\/\//i, 'https://')
}

function fromExa(result) {
  const publishedAt = result.publishedDate || ''
  const url = openableUrl(result.url)
  return {
    url,
    title: String(result.title || '').trim(),
    source: hostOf(url),
    date: publishedAt.slice(0, 10),
    publishedAt,
    text: String(result.text || ''),
    image: String(result.image || ''), // the article's main photo, when Exa found one
    via: 'exa',
  }
}

// Sites whose stories are made up (satire or generated news). Their results are dropped.
// waukeshacitynews.com: invented stories under a joke byline (found 2026-12-03).
export const BLOCKED_DOMAINS = ['waukeshacitynews.com']

export const isBlocked = (url) => {
  const host = String(url || '').replace(/^https?:\/\//, '').split('/')[0].replace(/^www\./, '').toLowerCase()
  return BLOCKED_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`))
}

/** News articles for one query, published between `from` and `to` (inclusive days). */
const EN_WORDS = new Set('the and of to in is for on that with as by at from it was are its has have will be this an said which their more new were but or not also been after who about'.split(' '))
// Common words of other languages that are not English words.
const OTHER_WORDS = new Set(('el los las del por con una para es como pero sus más ' + // Spanish
  'do da em um uma não os dos das ao mais ' + // Portuguese
  'der die und den von zu das mit sich des auf für ist im dem nicht ein eine als auch werden aus hat dass sie nach wird bei ' + // German
  'le et les des du une que est pour qui dans par sur au avec ce pas plus ' + // French
  'en van het een dat op te zijn met voor niet aan er om ook als ' + // Dutch
  'di che il della dei sono ' + // Italian
  'se na je v že pro ale jako ' + // Czech
  'sa pre ako aj už ktoré ktorý ktorá alebo ' + // Slovak (found 2026-12-04)
  'az és hogy nem egy meg van már csak mint') // Hungarian (not "a" or "is": English words)
  .split(/\s+/).filter((w) => w && !EN_WORDS.has(w)))

/**
 * Is the article in English? Only English articles are kept. Not English: mostly a non-Latin script
 * (Chinese, Japanese, Cyrillic, Arabic), or more common words of another language than of English.
 * Checked on all 2,683 stored articles (2026-12-03): it found the 15 foreign ones and no English one.
 */
export function isEnglish(title, text) {
  const sample = `${title || ''} ${String(text || '').slice(0, 4000)}`
  const letters = sample.match(/\p{L}/gu) || []
  const latin = sample.match(/\p{Script=Latin}/gu) || []
  if (letters.length >= 5 && latin.length / letters.length < 0.8) return false
  if (letters.length < 20) return true // too little text to tell
  const words = sample.toLowerCase().match(/[a-z\u00c0-\u024f]+/g) || []
  const en = words.filter((w) => EN_WORDS.has(w)).length
  const other = words.filter((w) => OTHER_WORDS.has(w)).length
  // Another language's words must outnumber English ones and be a real share of the text: scrambled
  // paywall text has stray scraps like "do" and "na", and a list page has few words of either kind.
  return !(other > en && other >= 0.08 * words.length)
}

export async function exaNews(
  query,
  { from, to, numResults = 10, excludeDomains = [], textChars = TEXT_CHARS, includeText = '', includeDomains = [], category = 'news' },
) {
  const body = {
    query,
    type: 'auto',
    userLocation: 'US',
    numResults,
    startPublishedDate: `${from}T00:00:00.000Z`,
    endPublishedDate: `${to}T23:59:59.999Z`,
    contents: { text: { maxCharacters: textChars } },
  }
  if (category) body.category = category // null: any page, e.g. a company's own press releases and blog
  if (excludeDomains.length) body.excludeDomains = excludeDomains
  if (includeDomains.length) body.includeDomains = includeDomains
  // Exa keeps only pages whose text has this phrase (one phrase, up to 5 words), e.g. the company name.
  if (includeText) body.includeText = [includeText]
  const data = await exaRequest(body)
  return (data.results || [])
    .map(fromExa)
    .filter((article) => article.url && article.title && article.date >= from && article.date <= to)
    .filter((article) => !isBlocked(article.url) && isEnglish(article.title, article.text))
}

/**
 * Page text for links found elsewhere (the Grok bot, a person): Exa contents, $0.001 a page. Same shape and the
 * same filters as exaNews (blocked sites, English only). Links Exa cannot read are left out.
 */
export async function exaContents(urls, { textChars = 15000 } = {}) {
  const out = []
  for (let i = 0; i < urls.length; i += 50) {
    const payload = await exaPost('https://api.exa.ai/contents', {
      urls: urls.slice(i, i + 50),
      text: { maxCharacters: textChars },
    })
    out.push(...(payload.results || []).map(fromExa))
  }
  return out.filter((a) => a.url && a.title && a.text.length > 300 && !isBlocked(a.url) && isEnglish(a.title, a.text))
}

const decodeXml = (text) =>
  text
    .replace(/<!\[CDATA\[(.*?)\]\]>/gs, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')

const tag = (xml, name) => decodeXml(xml.match(new RegExp(`<${name}[^>]*>(.*?)</${name}>`, 's'))?.[1] || '').trim()

/** Google News RSS headlines for one query. Never throws: a failed feed is an empty list. */
export async function googleNewsHeadlines(query, { from, to }) {
  const q = `${query} after:${addDays(from, -1)} before:${addDays(to, 1)}`
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (news-feed-prototype)' } })
    if (!res.ok) return []
    const xml = await res.text()
    return [...xml.matchAll(/<item>(.*?)<\/item>/gs)]
      .map(([, item]) => {
        const publisher = tag(item, 'source')
        const published = new Date(tag(item, 'pubDate'))
        const publishedAt = Number.isNaN(published.getTime()) ? '' : published.toISOString()
        // Google appends " - Publisher" to every headline.
        const title = tag(item, 'title').replace(new RegExp(`\\s+-\\s+${escapeRegExp(publisher)}$`), '')
        return { url: '', title, source: publisher, date: publishedAt.slice(0, 10), publishedAt, text: '', image: '', via: 'google' }
      })
      .filter((article) => article.title && article.date >= from && article.date <= to)
  } catch {
    return []
  }
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Find the real page and text for a Google News headline. Returns null when Exa has no close match. */
export async function resolveWithExa(headline) {
  const data = await exaRequest({
    query: headline.title,
    type: 'auto',
    numResults: 3,
    startPublishedDate: `${addDays(headline.date, -3)}T00:00:00.000Z`,
    endPublishedDate: `${addDays(headline.date, 3)}T23:59:59.999Z`,
    contents: { text: { maxCharacters: TEXT_CHARS } },
  })
  const match = (data.results || []).map(fromExa)
    .find((article) => titleSimilarity(article.title, headline.title) >= 0.5 && isEnglish(article.title, article.text))
  if (!match) return null
  return { ...match, date: match.date || headline.date, publishedAt: match.publishedAt || headline.publishedAt, via: 'google' }
}

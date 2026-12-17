#!/usr/bin/env node
/**
 * Fill the table automatisor_global_articles from the links that automatisor_source_sites already has.
 * Only two source types are used: Press Releases and Supply Chain Publications.
 *
 *   node ingest/from-sources.mjs                 collect, fetch with Exa, set account and site, write the report
 *   node ingest/from-sources.mjs --limit 30      the same, for the first 30 links only (a test)
 *   node ingest/from-sources.mjs --insert        the same, and then insert the rows into the table
 *
 * Steps:
 *   1. Read the two source types from automatisor_source_sites (read only).
 *   2. Join repeated links. One link is one article.
 *   3. Exa fetches the page of each link. A link passes when Exa returns text. Each page is fetched one time
 *      and kept in cache/global-table-exa-pages.jsonl, so a second run costs nothing.
 *   4. Set the account and the site.
 *        - account_id: the account of the source row. When two accounts list one link, the account whose
 *          web domain is the domain of the link gets it.
 *        - site_id: a link in a site's row is NOT always about that site (one site row can hold hundreds of
 *          company-wide press releases). So a site is kept only when the page text names the street of the
 *          site, or its city. The city of the company's head office does not count, because press releases
 *          start with it. No confirmed site, or more than one, means: account only, site_id empty.
 *   5. Insert (only with --insert). A link that is already in the table is left as it is.
 *
 * Output: ingest/output/from-sources-articles.json   the rows
 *         ingest/output/from-sources-rejected.json   the links that Exa could not read
 *         ingest/output/from-sources.md              the readable report
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ROOT, mapLimit } from './lib/util.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const OUTPUT = resolve(HERE, 'output')
const CACHE_DIR = resolve(ROOT, 'cache')
const PAGES = resolve(CACHE_DIR, 'global-table-exa-pages.jsonl')
mkdirSync(OUTPUT, { recursive: true })
mkdirSync(CACHE_DIR, { recursive: true })

const args = process.argv.slice(2)
const doInsert = args.includes('--insert')
const limit = args.includes('--limit') ? Number(args[args.indexOf('--limit') + 1]) : Infinity

const env = Object.fromEntries(
  readFileSync(resolve(ROOT, '..', '.env'), 'utf8')
    .split('\n')
    .filter((line) => line.includes('=') && !line.startsWith('#'))
    .map((line) => [line.slice(0, line.indexOf('=')).trim(), line.slice(line.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]),
)
const dbHeaders = { apikey: env.VITE_SUPABASE_ANON_KEY, Authorization: `Bearer ${env.VITE_SUPABASE_ANON_KEY}` }
async function select(table, query) {
  const res = await fetch(`${env.VITE_SUPABASE_URL}/rest/v1/${table}?${query}`, { headers: dbHeaders })
  if (!res.ok) throw new Error(`Read of ${table} failed (${res.status}): ${(await res.text()).slice(0, 200)}`)
  return res.json()
}
/** Read rows by id, in groups, so the request link stays short. */
async function selectIn(table, columns, idColumn, ids) {
  const rows = []
  for (let i = 0; i < ids.length; i += 60) rows.push(...(await select(table, `select=${columns}&${idColumn}=in.(${ids.slice(i, i + 60).join(',')})`)))
  return rows
}

// ---- Step 1: the source rows ----
// Blogs ('blogs') are left out for now: most of those pages are marketing articles, not news.
const LIST_KEY = { 'Press Releases': 'press_releases', 'Supply Chain Publications': 'supply_chain_publications' }
const sourceRows = []
for (const type of Object.keys(LIST_KEY)) {
  // Small pages: the metadata column is large, and a big page runs into the statement timeout.
  for (let offset = 0; ; offset += 25) {
    const page = await select('automatisor_source_sites', `select=source_id,account_id,site_id,company_name,source_type,metadata&source_type=eq.${encodeURIComponent(type)}&order=source_id&limit=25&offset=${offset}`)
    sourceRows.push(...page)
    if (page.length < 25) break
  }
}

// ---- Step 2: one link is one article ----
const urlKey = (url) => String(url || '').trim().replace(/^https?:\/\/(www\.)?/i, '').replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase()
const hostOfKey = (key) => key.split('/')[0]
const fullDay = (value) => (/^\d{4}-\d{2}-\d{2}/.test(String(value || '')) ? String(value).slice(0, 10) : null)
const links = new Map()
let itemCount = 0
for (const row of sourceRows) {
  for (const item of row.metadata?.[LIST_KEY[row.source_type]] || []) {
    if (!/^https?:\/\//i.test(String(item.url || '').trim())) continue
    itemCount += 1
    const key = urlKey(item.url)
    if (!links.has(key)) links.set(key, { key, url: item.url.trim(), title: null, date: null, accounts: new Map(), sites: new Set(), accountLevel: false, types: new Set() })
    const link = links.get(key)
    // Prefer the https form of the link.
    if (/^http:/i.test(link.url) && /^https:/i.test(item.url)) link.url = item.url.trim()
    if (!link.title && String(item.title || '').trim()) link.title = String(item.title).trim()
    if (!link.date && fullDay(item.date)) link.date = fullDay(item.date)
    link.accounts.set(row.account_id, row.company_name)
    link.types.add(row.source_type)
    if (row.site_id) link.sites.add(`${row.account_id}|${row.site_id}`)
    else link.accountLevel = true
  }
}
const allLinks = [...links.values()].slice(0, limit)
console.log(`${sourceRows.length} source rows, ${itemCount} links, ${links.size} different links.${limit < Infinity ? ` Test: the first ${allLinks.length}.` : ''}`)

// ---- The accounts and sites that the links name ----
const accountIds = [...new Set(allLinks.flatMap((link) => [...link.accounts.keys()]))]
const siteIds = [...new Set(allLinks.flatMap((link) => [...link.sites].map((pair) => pair.split('|')[1])))]
const accounts = new Map((await selectIn('accounts', 'account_id,company_name,account_domain,hq_city', 'account_id', accountIds)).map((row) => [row.account_id, row]))
const sites = new Map((await selectIn('account_sites', 'site_id,account_id,street,city,state,zip', 'site_id', siteIds)).map((row) => [row.site_id, row]))

// ---- Step 3: Exa fetches each page, one time ----
const pages = new Map()
if (existsSync(PAGES)) for (const line of readFileSync(PAGES, 'utf8').split('\n')) if (line.trim()) { const page = JSON.parse(line); pages.set(page.key, page) }
const TEXT_CHARS = 8000
const MIN_CHARS = 200 // less text than this is an empty or blocked page
async function exaContents(urls, attempt = 1) {
  const res = await fetch('https://api.exa.ai/contents', {
    method: 'POST',
    headers: { 'x-api-key': env.EXA_API_KEY, 'Content-Type': 'application/json' },
    // "fallback": use Exa's stored copy of the page, and crawl the page now only when Exa has no copy.
    body: JSON.stringify({ urls, text: { maxCharacters: TEXT_CHARS }, livecrawl: 'fallback' }),
  })
  if ((res.status === 429 || res.status >= 500) && attempt < 4) {
    await new Promise((done) => setTimeout(done, 2000 * attempt))
    return exaContents(urls, attempt + 1)
  }
  if (!res.ok) throw new Error(`Exa failed (${res.status}): ${(await res.text()).slice(0, 200)}`)
  return res.json()
}
const toFetch = allLinks.filter((link) => !pages.has(link.key))
const batches = []
for (let i = 0; i < toFetch.length; i += 25) batches.push(toFetch.slice(i, i + 25))
let fetchedCount = 0
let failedBatches = 0
let noCredits = false
await mapLimit(batches, 3, async (batch) => {
  if (noCredits) return
  let data
  try {
    data = await exaContents(batch.map((link) => link.url))
  } catch (error) {
    failedBatches += 1
    if (/NO_MORE_CREDITS/.test(error.message)) {
      if (!noCredits) console.error('  Exa has no credits left. The remaining links are not fetched.')
      noCredits = true
      return
    }
    console.error(`  A group of ${batch.length} links failed and is not saved: ${error.message}`)
    return
  }
  for (const link of batch) {
    const result = (data.results || []).find((item) => item.id === link.url || item.url === link.url || urlKey(item.url) === link.key || urlKey(item.id) === link.key)
    const status = (data.statuses || []).find((item) => item.id === link.url)
    const text = String(result?.text || '').trim()
    const page = { key: link.key, url: link.url, ok: text.length >= MIN_CHARS, chars: text.length, error: text.length >= MIN_CHARS ? null : status?.error?.tag || (text ? 'too little text' : 'no text'), title: result?.title || null, publishedDate: result?.publishedDate || null, text }
    pages.set(link.key, page)
    appendFileSync(PAGES, `${JSON.stringify(page)}\n`)
  }
  fetchedCount += batch.length
  if (fetchedCount % 500 < 25) console.log(`  Exa: ${fetchedCount} of ${toFetch.length} pages`)
})
console.log(`Exa fetched ${fetchedCount} new pages. ${allLinks.length - toFetch.length} were already saved.${failedBatches ? ` ${failedBatches} groups failed; run again to retry them.` : ''}`)

// ---- Step 4: the account and the site of each article ----
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const wordMatch = (text, phrase) => new RegExp(`(^|[^a-z0-9])${escape(phrase.toLowerCase()).replace(/\s+/g, '\\s+')}([^a-z0-9]|$)`).test(text)
/** Does the page name this site? Returns the reason, or null. */
function siteEvidence(site, account, text, title) {
  const street = String(site.street || '').trim().toLowerCase()
  // "1100 Valley Rd" -> the number and the first word of the street name.
  const streetStart = street.match(/^(\d+[a-z]?)\s+(?:[nsew]\.?\s+)?([a-z0-9]+)/)
  if (streetStart && new RegExp(`(^|[^0-9])${escape(streetStart[1])}\\s+(?:[a-z]+\\.?\\s+)?${escape(streetStart[2])}`).test(text)) return 'street'
  const city = String(site.city || '').trim().toLowerCase()
  if (city.length < 3) return null
  // A press release starts with the city of the head office, so that city does not show the site.
  if (city === String(account?.hq_city || '').trim().toLowerCase()) return null
  // One mention can be the dateline of a press release ("ARLINGTON, Texas --"), which is the head office.
  // So the city must be in the title, or in the text two times or more.
  const mentions = text.match(new RegExp(`(^|[^a-z0-9])${escape(city).replace(/\\s+/g, '\\s+')}(?=[^a-z0-9]|$)`, 'g')) || []
  return wordMatch(title, city) || mentions.length >= 2 ? 'city' : null
}

const articles = []
const rejected = []
const notFetched = []
for (const link of allLinks) {
  const page = pages.get(link.key)
  if (!page) { notFetched.push(link.url); continue }
  // The account. Two accounts can list one link: the owner of the web domain gets it.
  let accountId = [...link.accounts.keys()][0]
  let accountNote = null
  if (link.accounts.size > 1) {
    const host = hostOfKey(link.key)
    const owner = [...link.accounts.keys()].find((id) => { const domain = String(accounts.get(id)?.account_domain || '').toLowerCase().replace(/^www\./, ''); return domain && (host === domain || host.endsWith(`.${domain}`)) })
    accountId = owner || accountId
    accountNote = `listed by ${[...link.accounts.values()].join(' and ')}; ${owner ? 'the owner of the web domain was chosen' : 'no domain owner, the first was chosen'}`
  }
  const account = accounts.get(accountId)
  if (!account) { rejected.push({ url: link.url, reason: 'the account is not in the accounts table', source_types: [...link.types] }); continue }
  if (!page.ok) { rejected.push({ url: link.url, title: link.title, company_name: account.company_name, reason: `Exa: ${page.error}`, chars: page.chars, source_types: [...link.types] }); continue }
  // The site. Only the sites whose source row lists the link are candidates, and the page must name the site.
  const text = `${link.title || ''} ${page.title || ''} ${page.text}`.toLowerCase()
  const candidates = [...link.sites].map((pair) => pair.split('|')).filter(([owner]) => owner === accountId).map(([, id]) => sites.get(id)).filter(Boolean)
  const confirmed = candidates.map((site) => ({ site, evidence: siteEvidence(site, account, text, `${link.title || ''} ${page.title || ''}`.toLowerCase()) })).filter((entry) => entry.evidence)
  // Two sites in one city: the street decides.
  const byStreet = confirmed.filter((entry) => entry.evidence === 'street')
  const chosen = confirmed.length === 1 ? confirmed[0] : byStreet.length === 1 ? byStreet[0] : null
  const siteNote = !candidates.length ? 'account level in the source' : chosen ? `site confirmed by the ${chosen.evidence} in the text` : confirmed.length > 1 ? `the text names ${confirmed.length} sites` : 'listed for a site, but the text does not name it'
  articles.push({
    article_url: link.url,
    title: link.title || page.title || null,
    published_date: link.date || fullDay(page.publishedDate),
    account_id: accountId,
    site_id: chosen ? chosen.site.site_id : null,
    company_name: account.company_name,
    city: chosen ? chosen.site.city || null : null,
    state: chosen ? chosen.site.state || null : null,
    zip: chosen ? chosen.site.zip || null : null,
    // Not columns of the table; for the report only.
    _source_types: [...link.types],
    _site_note: siteNote,
    _account_note: accountNote,
    _chars: page.chars,
  })
}
writeFileSync(resolve(OUTPUT, 'from-sources-articles.json'), JSON.stringify(articles, null, 2))
writeFileSync(resolve(OUTPUT, 'from-sources-rejected.json'), JSON.stringify(rejected, null, 2))

// ---- Step 5: insert ----
let inserted = null
if (doInsert) {
  inserted = 0
  const rows = articles.map(({ article_url, title, published_date, account_id, site_id, company_name, city, state, zip }) => ({ article_url, title, published_date, account_id, site_id, company_name, city, state, zip }))
  for (let i = 0; i < rows.length; i += 200) {
    const res = await fetch(`${env.VITE_SUPABASE_URL}/rest/v1/automatisor_global_articles?on_conflict=article_url&select=article_id`, {
      method: 'POST',
      // "ignore-duplicates": a link that is already in the table keeps its row, with its summary.
      headers: { ...dbHeaders, 'Content-Type': 'application/json', Prefer: 'resolution=ignore-duplicates,return=representation' },
      body: JSON.stringify(rows.slice(i, i + 200)),
    })
    const body = await res.json()
    if (!res.ok) throw new Error(`Insert failed at row ${i} (${res.status}): ${JSON.stringify(body).slice(0, 300)}`)
    inserted += body.length
  }
}

// ---- The report ----
const count = (list, keyOf) => { const out = {}; for (const item of list) for (const key of [].concat(keyOf(item))) out[key] = (out[key] || 0) + 1; return Object.entries(out).sort((a, b) => b[1] - a[1]) }
const cell = (text) => String(text ?? '').replace(/\|/g, '/').replace(/\s+/g, ' ')
const withSite = articles.filter((article) => article.site_id)
const lines = ['# Global articles from automatisor_source_sites', '']
lines.push('Source types: Press Releases and Supply Chain Publications. Each page was fetched with Exa.', '')
lines.push('## Numbers', '', '| Measure | Value |', '|---|---:|')
lines.push(`| Source rows read | ${sourceRows.length} |`, `| Links in those rows | ${itemCount} |`, `| Different links | ${links.size} |`)
lines.push(`| Links that Exa could read | ${articles.length} |`, `| Links that Exa could not read | ${rejected.length} |`, `| Links not fetched yet (a failed group) | ${notFetched.length} |`)
lines.push(`| Articles with account and site | ${withSite.length} |`, `| Articles with account only | ${articles.length - withSite.length} |`)
lines.push(`| Accounts | ${new Set(articles.map((article) => article.account_id)).size} |`, `| Sites | ${new Set(withSite.map((article) => article.site_id)).size} |`)
lines.push(`| Articles with a published date | ${articles.filter((article) => article.published_date).length} |`)
if (inserted != null) lines.push(`| New rows inserted in this run | ${inserted} |`)
lines.push('', '## By source type', '', '| Source type | Readable | Not readable |', '|---|---:|---:|')
for (const type of Object.keys(LIST_KEY)) lines.push(`| ${type} | ${articles.filter((article) => article._source_types.includes(type)).length} | ${rejected.filter((item) => item.source_types.includes(type)).length} |`)
lines.push('', '## How the site was decided', '', '| Result | Articles |', '|---|---:|')
for (const [note, n] of count(articles, (article) => article._site_note.replace(/names \d+ sites/, 'names several sites'))) lines.push(`| ${note} | ${n} |`)
lines.push('', '## Why Exa could not read a link', '', '| Reason | Links |', '|---|---:|')
for (const [reason, n] of count(rejected, (item) => item.reason)) lines.push(`| ${reason} | ${n} |`)
lines.push('', '## By account', '', '| Company | Articles | With a site | Not readable |', '|---|---:|---:|---:|')
for (const [name, n] of count(articles, (article) => article.company_name)) lines.push(`| ${cell(name)} | ${n} | ${withSite.filter((article) => article.company_name === name).length} | ${rejected.filter((item) => item.company_name === name).length} |`)
const twoAccounts = articles.filter((article) => article._account_note)
if (twoAccounts.length) {
  lines.push('', '## Links that two accounts list', '')
  for (const article of twoAccounts) lines.push(`- ${article.article_url} → ${cell(article.company_name)} (${article._account_note})`)
}
lines.push('', '## Articles with a site', '', '| Company | City | Evidence | Title |', '|---|---|---|---|')
for (const article of withSite) lines.push(`| ${cell(article.company_name)} | ${cell(article.city)}, ${article.state} | ${article._site_note.replace('site confirmed by the ', '').replace(' in the text', '')} | [${cell(article.title || article.article_url).slice(0, 90)}](${article.article_url}) |`)
writeFileSync(resolve(OUTPUT, 'from-sources.md'), `${lines.join('\n')}\n`)

console.log(`${articles.length} readable articles (${withSite.length} with a site, ${articles.length - withSite.length} account only). ${rejected.length} not readable. ${notFetched.length} not fetched.`)
for (const [note, n] of count(articles, (article) => article._site_note.replace(/names \d+ sites/, 'names several sites'))) console.log(`  ${String(n).padStart(5)}  ${note}`)
for (const [reason, n] of count(rejected, (item) => item.reason)) console.log(`  rejected ${String(n).padStart(5)}  ${reason}`)
if (inserted != null) console.log(`${inserted} new rows inserted into automatisor_global_articles.`)

#!/usr/bin/env node
/**
 * Find news about watched companies and their facilities, and add it to automatisor_global_articles.
 * from-sources.mjs only fetches links already stored for an account; from-zip.mjs searches by place.
 * This one searches by company and by facility, so a site with few stories gets its own news.
 *
 *   node ingest/from-company.mjs --site <site_id> [--site <site_id> ...]    dry run: search, judge, report
 *   node ingest/from-company.mjs --site <id> --from 2026-10-03 --to 2026-12-03 --insert
 *   node ingest/from-company.mjs --account <account_id> [--account ...]     company-wide news only
 *   node ingest/from-company.mjs --site <id> --no-company                   facility news only
 *   ... --links <file.json>  screen these links instead of searching (a JSON list of links, or of {"url": ...}),
 *                            e.g. from the Grok bot; dates outside --from/--to are dropped. The report is saved as links-*.json.
 *
 * For each site, the company that owns it is watched too (company-wide news), unless --no-company.
 *
 * Steps:
 *   1. The watch list: each site (account_sites) and its company (accounts).
 *   2. Exa news search in the date range. Per site: the company with the town, the street address, and
 *      the town with jobs, layoffs, expansion and automation. Per company: supply chain topics. Each
 *      search keeps only pages that name the company (Exa includeText). Links already stored are dropped.
 *   3. The model reads each article: is the company a main subject, is it business news a sales team can
 *      act on, is it a property page, and is it about the watched facility (or another named one)?
 *   4. Kept: about the company, business news (not a store, a job ad, a crime or a property page),
 *      usefulness --min-use (5) or more.
 *   5. account_id is the company. site_id only when the article is about the watched facility; then
 *      the street, city, state and zip are the site's. For another facility the page names, its
 *      address goes on the row (review_articles.py completes it with Google).
 *   6. With --insert: the rows go in; the page text goes into cache/global-table-exa-pages.jsonl.
 *      Next: python3 -I run.py --article-ids ... --write --migrate, then review_articles.py.
 *
 * Output: ingest/output/from-company-<time>.json and .md.
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnvLocal } from './lib/env.mjs'
import { completeJson } from './lib/openai.mjs'
import { exaContents, exaNews, isBlocked } from './lib/sources.mjs'
import { ROOT, addDays, hash, hostOf, isoDay, mapLimit, readCache, writeCache } from './lib/util.mjs'

loadEnvLocal(ROOT)

const HERE = dirname(fileURLToPath(import.meta.url))
const OUTPUT = resolve(HERE, 'output')
const PAGES = resolve(ROOT, 'cache', 'global-table-exa-pages.jsonl')
mkdirSync(OUTPUT, { recursive: true })

const args = process.argv.slice(2)
const arg = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback)
const all = (name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : [])).filter(Boolean)
const SITES = all('--site')
const ACCOUNTS = all('--account')
const NO_COMPANY = args.includes('--no-company') // facility searches only (company-wide news is searched on another day)
const TODAY = isoDay(new Date())
const TO = [arg('--to', TODAY), TODAY].sort()[0]
const FROM = arg('--from', addDays(TO, -60))
const MIN_USE = Number(arg('--min-use', 5))
const PER_TARGET = Number(arg('--limit', 40)) // most kept articles per site or company
const INSERT = args.includes('--insert')
const LINKS = arg('--links') // screen these links instead of searching (see the header)
if (!SITES.length && !ACCOUNTS.length) {
  console.error('Give at least one site or account: node ingest/from-company.mjs --site <site_id> | --account <account_id>')
  process.exit(1)
}
const TEXT_CHARS = 15000

const STATES = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut',
  DE: 'Delaware', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa',
  KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan',
  MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire',
  NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio',
  OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota',
  TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia',
  WI: 'Wisconsin', WY: 'Wyoming', DC: 'District of Columbia',
}

// ── Supabase (the anon key, as the other ingest scripts) ──────────────────────
const SB_URL = process.env.VITE_SUPABASE_URL
const SB_HEADERS = {
  apikey: process.env.VITE_SUPABASE_ANON_KEY,
  Authorization: `Bearer ${process.env.VITE_SUPABASE_ANON_KEY}`,
  'Content-Type': 'application/json',
}
async function sb(path, { method = 'GET', body, prefer, range } = {}) {
  const headers = { ...SB_HEADERS }
  if (prefer) headers.Prefer = prefer
  if (range) headers.Range = range
  const res = await fetch(`${SB_URL}/rest/v1/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined })
  if (!res.ok) throw new Error(`${method} ${path.split('?')[0]} failed (${res.status}): ${(await res.text()).slice(0, 300)}`)
  const text = await res.text()
  return text ? JSON.parse(text) : null
}
async function sbAll(path) {
  const rows = []
  for (let start = 0; ; start += 1000) {
    const page = await sb(path, { range: `${start}-${start + 999}` })
    rows.push(...page)
    if (page.length < 1000) return rows
  }
}
const inList = (values) => `(${values.map((v) => `"${v}"`).join(',')})`

// ── 1. The watch list ─────────────────────────────────────────────────────────
const LEGAL = /\b(inc|llc|ltd|corp|corporation|co|company|the|holdings|group)\b\.?/gi
const coreName = (name) => String(name || '').replace(LEGAL, '').replace(/[,.]/g, ' ').replace(/\s+/g, ' ').trim()
const streetOf = (address) => String(address || '').split(',')[0].trim()

// In groups of 100 ids: a long id list makes the request address too long.
async function byIds(table, select, column, ids) {
  const rows = []
  for (let i = 0; i < ids.length; i += 100) rows.push(...(await sb(`${table}?select=${select}&${column}=in.${inList(ids.slice(i, i + 100))}`)))
  return rows
}

async function watchList() {
  const sites = await byIds('account_sites', 'site_id,account_id,full_address,city,state,zip', 'site_id', SITES)
  const accountIds = [...new Set([...sites.map((s) => s.account_id), ...ACCOUNTS])]
  const allAccounts = await byIds('accounts', 'account_id,company_name,account_domain', 'account_id', accountIds)
  const byId = new Map(allAccounts.map((a) => [a.account_id, a]))
  const accounts = NO_COMPANY ? allAccounts.filter((a) => ACCOUNTS.includes(a.account_id)) : allAccounts
  return {
    sites: sites.map((s) => ({
      ...s,
      street: streetOf(s.full_address),
      stateName: STATES[String(s.state || '').toUpperCase()] || s.state || '',
      account: byId.get(s.account_id),
    })),
    accounts,
  }
}

// ── 2. Search ─────────────────────────────────────────────────────────────────
function siteQueries(site) {
  const name = coreName(site.account.company_name)
  const town = `${site.city}, ${site.stateName}`
  return [
    `${name} distribution center ${town}`,
    `${name} warehouse ${town}`,
    `"${site.street}" ${site.city}`,
    `${name} ${site.city} jobs hiring layoffs`,
    `${name} ${site.city} expansion automation investment`,
  ]
}

function companyQueries(account) {
  const name = coreName(account.company_name)
  return [
    `${name} supply chain news`,
    `${name} new distribution center or fulfillment center`,
    `${name} warehouse automation robots`,
    `${name} warehouse layoffs or closing`,
    `${name} logistics or supply chain executive appointed`,
    `${name} acquisition or merger`,
    `${name} warehouse workers union or labor`,
    `${name} peak season hiring warehouse`,
  ]
}

// The company's own website: press releases, newsroom and blog posts (they are not in Exa's news category).
function ownSiteQueries(account) {
  if (!account.account_domain) return []
  return ['press release announcement', 'news facility warehouse distribution center expansion']
    .map((q) => ({ q, own: account.account_domain }))
}

async function search(target) {
  const found = new Map()
  const name = coreName(target.account.company_name)
  const lists = await mapLimit(target.queries, 4, async (query) => {
    const { q, own } = typeof query === 'string' ? { q: query } : query
    const key = `company-search-${hash(`${q}|${name}|${own || ''}|${FROM}|${TO}`)}`
    const saved = readCache(key, 24 * 3600 * 1000) // a day: news searches go stale
    if (saved) return saved
    const result = await exaNews(q, own
      ? { from: FROM, to: TO, numResults: 15, textChars: TEXT_CHARS, includeDomains: [own], category: null }
      : { from: FROM, to: TO, numResults: 15, textChars: TEXT_CHARS, includeText: name })
    writeCache(key, result)
    return result
  })
  target.queries.forEach((query, i) => {
    const q = typeof query === 'string' ? query : `${query.own}: ${query.q}`
    for (const a of lists[i] || []) if (!isBlocked(a.url) && !found.has(a.url)) found.set(a.url, { ...a, query: q })
  })
  return [...found.values()]
}

// Links from a file (the Grok bot), read with Exa contents; dates outside the range are dropped.
async function linkArticles(file) {
  const list = JSON.parse(readFileSync(file, 'utf8'))
  const urls = [...new Set((Array.isArray(list) ? list : list.articles || []).map((x) => (typeof x === 'string' ? x : x.url)).filter(Boolean))]
  return (await exaContents(urls)).filter((a) => !a.date || (a.date >= FROM && a.date <= TO))
}

// ── 3. Judge ──────────────────────────────────────────────────────────────────
const JUDGE = `You screen news for a sales team that sells warehouse and operations solutions
(automation, software, staffing) to companies that run warehouses, distribution centers and plants.

The watched company: {{company}} (website {{domain}}).
{{siteLine}}

Read the article and answer in JSON only:
{
 "about_company": true when {{company}} itself is a main subject of the article. false when it is only named in a list, as a customer or partner in passing, in an ad, or when the article is about a different company with a similar name,
 "business_event": true when the article reports something that happened or will happen at {{company}} that a sales team can act on: a facility opening, move, expansion, lease, closing, layoffs, hiring, wages, new jobs, an investment, a deal, a new leader in operations or supply chain, a contract or customer, automation or software, volume or demand changes, labor or union action, safety or legal cases, tax incentives, workplace safety cases (an OSHA citation, an injury on the job). false for store openings, closings and remodels (stores are not facilities), store promotions, product launches, sales events, earnings with no operations news, stock moves, fines and lawsuits about stores or products, crimes by a person (a shooting, a theft, an arrest, a trial) even at a warehouse, opinion pieces, investor advice (stock takeaways, "should you buy") and general shopping news, data centers,
 "page_kind": "property_page" when the page describes a building (a listing, lease comps, a project profile) instead of reporting news; "job_posting" for a single job ad or careers page; else "news",
 "usefulness": 0 to 10, how useful the story is to that sales team (10: one of the company's warehouses, plants or distribution centers opening, expanding, automating or cutting jobs; 0: nothing to act on),
 "about_watched_site": true when the story is about the watched facility above: its street address, or {{company}}'s facility in that town when the article does not give a street and the company has only that one facility there. false otherwise, and always false when no watched facility is given,
 "facility": the one facility of {{company}} the story is mainly about, or all fields "": {"name": "", "street": "the street address with a house number, only as the article states it", "city": "", "state": "two-letter code", "zip": "only as stated"},
 "reason": "one short sentence: what happened"
}

Title: {{title}}
Published: {{date}}
Site: {{host}}

{{text}}`

async function judge(article, target) {
  const key = `company-judge-v4-${hash(`${target.key}|${article.url}`)}` // a failed call is not saved
  const saved = readCache(key)
  if (saved) return saved
  const site = target.site
  const prompt = JUDGE.replaceAll('{{company}}', target.account.company_name)
    .replaceAll('{{domain}}', target.account.account_domain || 'unknown')
    .replace(
      '{{siteLine}}',
      site
        ? `The watched facility: ${site.full_address} (${target.account.company_name}'s facility in ${site.city}).`
        : 'No watched facility: this search is about the company as a whole.',
    )
    .replace('{{title}}', article.title)
    .replace('{{date}}', article.date)
    .replace('{{host}}', article.source)
    .replace('{{text}}', article.text.slice(0, 7000))
  try {
    const verdict = await completeJson(prompt)
    writeCache(key, verdict)
    return verdict
  } catch (err) {
    return { error: err.message }
  }
}

// ── Run ───────────────────────────────────────────────────────────────────────
const { sites, accounts } = await watchList()
const targets = [
  ...sites.map((site) => ({ key: `site:${site.site_id}`, label: `${site.account.company_name} · ${site.full_address}`,
    account: site.account, site, queries: siteQueries(site) })),
  ...accounts.map((account) => ({ key: `account:${account.account_id}`, label: `${account.company_name} (company)`,
    account, site: null, queries: [...companyQueries(account), ...ownSiteQueries(account)] })),
]
console.log(`1. watch list: ${sites.length} sites, ${accounts.length} companies; ${FROM} to ${TO}`)

const known = new Set((await sbAll('automatisor_global_articles?select=article_url&order=article_id')).map((r) => r.article_url))
const linked = LINKS ? await linkArticles(LINKS) : null
if (linked) console.log(`   --links: ${linked.length} readable English pages from ${LINKS}`)
const picked = new Map() // url → { article, verdict, target }
const summary = []
let failed = 0
for (const target of targets) {
  const found = (linked ?? (await search(target))).filter((a) => a.text && !known.has(a.url))
  const verdicts = await mapLimit(found, 8, (a) => judge(a, target))
  failed += verdicts.filter((v) => v?.error).length
  const kept = found
    .map((article, i) => ({ article, verdict: verdicts[i] || {}, target }))
    .filter(({ verdict: v }) => v.about_company && v.business_event && (v.page_kind || 'news') === 'news' && (v.usefulness || 0) >= MIN_USE)
    .sort((x, y) => (y.verdict.usefulness || 0) - (x.verdict.usefulness || 0) || y.article.date.localeCompare(x.article.date))
    .slice(0, PER_TARGET)
  let added = 0
  for (const k of kept) {
    const had = picked.get(k.article.url)
    // Found by a site search and a company search: the site's answer wins when it says it is that site.
    if (!had || (k.verdict.about_watched_site && !had.verdict.about_watched_site)) {
      if (!had) added += 1
      picked.set(k.article.url, k)
    }
  }
  summary.push({ target: target.label, found: found.length, kept: kept.length, new: added,
    site: kept.filter((k) => k.verdict.about_watched_site).length })
  console.log(`2. ${target.label}: ${found.length} new links, ${kept.length} kept (${summary.at(-1).site} about the site)`)
}
if (failed) console.log(`   ${failed} model calls failed. Run again to check them (the others are saved).`)

// One link per story: mirrors (arcamax.com and ec4.arcamax.com), section copies (law360.com/retail/…) and
// syndicated copies share a headline. Keep the one about the site, then the most useful, then the shortest link.
const headline = (title) => String(title || '').split(/\s+[|–—]\s+|\s+-\s+[A-Z][\w.]*\s*$/)[0].toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
// A lower rank is a better link: https, the main host (www or none, not a mirror like ec4.), then shorter.
const linkRank = (url) => {
  const mirror = hostOf(url).split('.').length > 2 ? 1 : 0 // ec4.arcamax.com, not arcamax.com
  return (url.startsWith('https://') ? 0 : 10000) + mirror * 1000 + url.length
}
const byHeadline = new Map()
for (const k of picked.values()) {
  const h = headline(k.article.title)
  const had = byHeadline.get(h)
  const better = !had || [
    Number(k.verdict.about_watched_site || 0) - Number(had.verdict.about_watched_site || 0),
    (k.verdict.usefulness || 0) - (had.verdict.usefulness || 0),
    linkRank(had.article.url) - linkRank(k.article.url),
  ].find((d) => d !== 0) > 0
  if (better) byHeadline.set(h, k)
}
const copies = picked.size - byHeadline.size
if (copies) console.log(`   ${copies} copies of the same headline dropped`)

const rows = [...byHeadline.values()].map(({ article, verdict, target }) => {
  const atSite = Boolean(target.site && verdict.about_watched_site)
  const f = verdict.facility || {}
  const site = target.site
  return {
    row: {
      article_url: article.url,
      title: article.title,
      published_date: article.date || null,
      account_id: target.account.account_id,
      site_id: atSite ? site.site_id : null,
      company_name: target.account.company_name,
      street: atSite ? site.street : f.street || null,
      city: atSite ? site.city : f.city || null,
      state: atSite ? site.state : f.state || null,
      zip: atSite ? site.zip : f.zip || null,
      image_url: /^https:\/\//.test(article.image) ? article.image : null,
      category_ids: [], // required column: the pipeline adds the categories later
    },
    verdict,
    article,
    target: target.label,
  }
})
console.log(`3. kept ${rows.length} articles; ${rows.filter((r) => r.row.site_id).length} about a watched site`)

// With milliseconds: --links runs can finish within the same second and would overwrite each other's report.
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23)
const outFile = resolve(OUTPUT, `${LINKS ? 'links-company' : 'from-company'}-${stamp}.json`)
const report = { from: FROM, to: TO, insert: INSERT, summary,
  rows: rows.map((r) => ({ ...r.row, target: r.target, usefulness: r.verdict.usefulness, reason: r.verdict.reason })) }
writeFileSync(outFile, JSON.stringify(report, null, 1))
writeFileSync(outFile.replace(/\.json$/, '.md'), [
  `# Company and facility news, ${FROM} to ${TO}`, '',
  '| Search | New links | Kept | About the site |', '|---|---|---|---|',
  ...summary.map((s) => `| ${s.target} | ${s.found} | ${s.kept} | ${s.site} |`), '',
  '| # | Date | Title | Company | Facility | Use | What happened |', '|---|---|---|---|---|---|---|',
  ...rows.map((r, i) => `| ${i + 1} | ${r.row.published_date || ''} | [${r.row.title.replace(/\|/g, '/')}](${r.row.article_url}) (${hostOf(r.row.article_url)}) | ${r.row.company_name} | ${r.row.site_id ? `site · ${r.row.street}, ${r.row.city}` : [r.row.street, r.row.city, r.row.state].filter(Boolean).join(', ') || '—'} | ${r.verdict.usefulness} | ${String(r.verdict.reason || '').replace(/\|/g, '/')} |`),
].join('\n'))
console.log(`   saved ${outFile.replace(`${ROOT}/`, '')} and .md`)

if (INSERT && rows.length) {
  if (failed) {
    console.error('   Not inserting while some articles are unchecked: run again first.')
    process.exit(1)
  }
  const inserted = await sb('automatisor_global_articles?on_conflict=article_url', {
    method: 'POST',
    body: rows.map((r) => r.row),
    prefer: 'resolution=ignore-duplicates,return=representation',
  })
  for (const r of rows) {
    appendFileSync(PAGES, `${JSON.stringify({ url: r.article.url, text: r.article.text, title: r.article.title, publishedDate: r.article.publishedAt })}\n`)
  }
  console.log(`4. inserted ${inserted.length} rows. Article ids:`)
  console.log(inserted.map((r) => r.article_id).join(' '))
  writeFileSync(outFile, JSON.stringify({ ...report, article_ids: inserted.map((r) => r.article_id) }, null, 1))
}

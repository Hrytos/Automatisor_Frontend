#!/usr/bin/env node
/**
 * Find local business news for one US zip code and add it to automatisor_global_articles.
 * The other finder (from-sources.mjs) only fetches links that are already stored for an account.
 * This one searches the news by place, so it also finds stories about companies that are not
 * accounts yet, and stories about the town itself. Those rows have no account_id and no site_id
 * (run migration/sql/optional-account-site.sql first).
 *
 *   node ingest/from-zip.mjs --zip 01801                                   dry run: search, judge, report
 *   node ingest/from-zip.mjs --zip 01801 --from 2026-11-01 --to 2026-12-31 --limit 10
 *   node ingest/from-zip.mjs --zip 01801 --limit 10 --insert               also insert the rows
 *   node ingest/from-zip.mjs --zip 01801 --links grok.json [--insert]      screen these links instead of searching (a JSON
 *                            list of links, or of {"url": ...}, e.g. from the Grok bot); report saved as links-zip-*.json
 *   node ingest/from-zip.mjs --zip 01801 --recheck [--insert]              after a prompt change: judge the stored
 *                                                                          local stories again; with --insert, write
 *                                                                          the new company on them and their tags
 *
 * Steps:
 *   1. The place: the model names the town, county, state and nearby towns of the zip.
 *   2. Exa news search, one query per topic (facilities, jobs, layoffs, deals, ...), in the date range.
 *      Links already in the table are dropped.
 *   3. The model reads each article: is the event local (the town, its county or a nearby town),
 *      and is it business news that can carry a signal? It also names the main company and the
 *      place of the event.
 *   4. The best `--limit` articles are kept (most useful first, then newest).
 *   5. Account and site: account_id only when the company matches an account by web domain or by
 *      exact name. site_id only when that account has a site at the same street address (same zip or town).
 *      Otherwise both stay empty: the article is still found by article_id, city and zip.
 *   6. With --insert: the rows go in, and the page text goes into cache/global-table-exa-pages.jsonl,
 *      so run.py does not fetch it again. Next: python3 -I run.py --article-ids ... --write --migrate
 *
 * Output: ingest/output/from-zip-<zip>.json (rows and rejected links) and .md (readable report).
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnvLocal } from './lib/env.mjs'
import { completeJson } from './lib/openai.mjs'
import { exaContents, exaNews, isBlocked } from './lib/sources.mjs'
import { ROOT, hash, hostOf, isoDay, mapLimit, readCache, writeCache } from './lib/util.mjs'

loadEnvLocal(ROOT)

const HERE = dirname(fileURLToPath(import.meta.url))
const OUTPUT = resolve(HERE, 'output')
const PAGES = resolve(ROOT, 'cache', 'global-table-exa-pages.jsonl')
mkdirSync(OUTPUT, { recursive: true })
mkdirSync(dirname(PAGES), { recursive: true })

const args = process.argv.slice(2)
const arg = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback)
const ZIP = arg('--zip', '')
const FROM = arg('--from', '2026-11-01')
const TODAY = isoDay(new Date())
const TO = [arg('--to', TODAY), TODAY].sort()[0] // no later than today
const LIMIT = Number(arg('--limit', 30))
const MIN_USE = Number(arg('--min-use', 5)) // usefulness 0-10 from the model; lower is not kept
const PER_COMPANY = Number(arg('--per-company', 2)) // one story can be on many sites: leave room for other stories
const INSERT = args.includes('--insert')
const LINKS = arg('--links') // screen these links instead of searching (see the header)
const RECHECK = args.includes('--recheck') // judge stored local stories again; with --insert, fix their company
if (!/^\d{5}$/.test(ZIP)) {
  console.error('Give a 5-digit zip: node ingest/from-zip.mjs --zip 01801')
  process.exit(1)
}

const TEXT_CHARS = 15000 // the pipeline reads up to 12,000 characters

// ── Supabase (read with the anon key, as the other ingest scripts do) ─────────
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
const quoted = (values) => `(${values.map((v) => `"${String(v).replace(/"/g, '\\"')}"`).join(',')})`

// ── 1. The place ──────────────────────────────────────────────────────────────
async function placeOf(zip) {
  const key = `zip-place-${zip}`
  const saved = readCache(key)
  if (saved) return saved
  const place = await completeJson(`US zip code ${zip}. Answer in JSON only:
{"city": "the town or city of this zip", "state": "two-letter state code", "state_name": "full state name",
 "county": "county name without the word County",
 "nearby": ["up to 8 towns or cities within about 10 miles, largest first"]}`)
  writeCache(key, place)
  return place
}

// ── 2. Search ─────────────────────────────────────────────────────────────────
function queries(p) {
  const town = `${p.city}, ${p.state_name}`
  return [
    `${town} warehouse or distribution center`,
    `${town} company opens new facility or headquarters`,
    `${town} company expansion lease jobs`,
    `${town} layoffs or plant closing`,
    `${town} manufacturing plant`,
    `${town} company acquires or is acquired`,
    // "business hires executive" was dropped (2026-12-04): it found none of the 82 stories kept in 6 zips.
    `${p.county} County ${p.state_name} warehouse logistics manufacturing news`,
    `${p.county} County ${p.state_name} new jobs company expansion`,
    `${(p.nearby || []).slice(0, 4).join(', ')} ${p.state_name} business facility news`,
  ]
}

async function search(p) {
  const found = new Map()
  const lists = await mapLimit(queries(p), 4, async (q) => {
    const key = `zip-search-${hash(`${q}|${FROM}|${TO}`)}`
    const saved = readCache(key, 24 * 3600 * 1000) // a day: news searches go stale
    if (saved) return saved
    const result = await exaNews(q, { from: FROM, to: TO, numResults: 15, textChars: TEXT_CHARS })
    writeCache(key, result)
    return result
  })
  queries(p).forEach((q, i) => {
    for (const a of lists[i] || []) if (!isBlocked(a.url) && !found.has(a.url)) found.set(a.url, { ...a, query: q })
  })
  return [...found.values()]
}

// ── 3. Judge ──────────────────────────────────────────────────────────────────
const JUDGE = `You screen news for a sales team that sells warehouse and operations solutions
(automation, software, staffing) to companies. The team watches the area of US zip code {{zip}}:
{{city}}, {{state}} ({{county}} County). Nearby towns: {{nearby}}.

Read the article and answer in JSON only:
{
 "local": true when the main event happens in {{city}}, in {{county}} County, or in one of the nearby towns. false when the place is only a dateline of a company based elsewhere, or the event is in another area,
 "business_event": true when the article reports a business event that a company or a place can be tied to: a facility opening, move, expansion, lease, closing, layoffs, hiring, new jobs, an investment, a deal (acquisition, merger, funding), a new leader, a contract or customer, automation or software, a tax incentive or grant, a labor union action. false for crime, sports, schools, weather, opinion, real estate listings, events calendars, a single job ad or careers page, and stories with no business event. Also false when the operation is not a business that could buy warehouse or plant solutions: a government agency or public project (a state hospital, a county building, a transit contract), a school or university, a nonprofit, a church, a housing or apartment project, a senior or retirement community, a hospital or clinic, a data center, a research institute or lab with no production, a self-storage facility, a restaurant, a store, mall or shopping center, a gym or entertainment venue, a landscaper, contractor or other small service business. Also false for awards, business anniversaries, market reports and trend pieces about many companies, ballot measures and election guides, hires in sales, marketing or other non-operations roles, and town meetings with no named company,
 "usefulness": 0 to 10, how useful the story is to that sales team (10: a warehouse, plant or distribution center opening or expanding with jobs or square feet; 0: nothing to act on),
 "company_name": the company that runs the operation the story is about (the one the sales team could sell to), as the article names it.
   For a property deal (a building bought, sold, built or leased) that is the occupant or tenant that uses the building, never the
   landlord, buyer, investor, developer or broker. "" when the article does not name that company, or the story is about the town
   or many companies,
 "owner_name": the landlord, buyer, investor or developer of the property when the story is a property deal, else "",
 "company_domain": the web domain of "company_name" when the article gives it or it is well known (like "example.com"), else "",
 "street": the street address of the event's facility, only when the article states it, else "",
 "city": the town or city of the event, else "",
 "state": two-letter state code of the event, else "",
 "zip": the zip code of the event's place when the article states it; else the main zip code of that town when you know it; else "",
 "zip_stated": true when the article itself states that zip,
 "reason": one short sentence
}

Title: {{title}}
Published: {{date}}
Site: {{host}}

{{text}}`

async function judge(article, p) {
  // v2: company_name is the operator, not the landlord. v3: no public, nonprofit or housing projects, no job ads. v4: no stores, awards or trend pieces.
  const key = `zip-judge-v5-${ZIP}-${hash(article.url)}` // a failed call is not saved, so a rerun tries it again
  const saved = readCache(key)
  if (saved) return saved
  const prompt = JUDGE.replaceAll('{{zip}}', ZIP)
    .replaceAll('{{city}}', p.city)
    .replaceAll('{{state}}', p.state)
    .replaceAll('{{county}}', p.county)
    .replaceAll('{{nearby}}', (p.nearby || []).join(', '))
    .replace('{{title}}', article.title)
    .replace('{{date}}', article.date)
    .replace('{{host}}', article.source)
    .replace('{{text}}', article.text.slice(0, 6000))
  // Reasoning effort low: on 150 pages, 146 of the same keep decisions (the default run twice: 147), 27% fewer output tokens.
  const verdict = await completeJson(prompt, { effort: 'low' })
  writeCache(key, verdict)
  return verdict
}

// Links from a file (the Grok bot), read with Exa contents; dates outside the range are dropped.
async function linkArticles(file) {
  const list = JSON.parse(readFileSync(file, 'utf8'))
  const urls = [...new Set((Array.isArray(list) ? list : list.articles || []).map((x) => (typeof x === 'string' ? x : x.url)).filter(Boolean))]
  return (await exaContents(urls)).filter((a) => !a.date || (a.date >= FROM && a.date <= TO))
}

// ── 5. Account and site ───────────────────────────────────────────────────────
const normName = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/[,.]/g, ' ')
    .replace(/\b(inc|llc|ltd|corp|corporation|co|company|the|holdings|group)\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
const normDomain = (s) => String(s || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0]

async function matchAccount(verdict) {
  const name = normName(verdict.company_name)
  const domain = normDomain(verdict.company_domain)
  if (!name && !domain) return null
  const tries = []
  if (domain) tries.push(`accounts?select=account_id,company_name,account_domain&account_domain=ilike.*${encodeURIComponent(domain)}*`)
  if (name) {
    const word = name.split(' ').sort((a, b) => b.length - a.length)[0]
    tries.push(`accounts?select=account_id,company_name,account_domain&company_name=ilike.*${encodeURIComponent(word)}*`)
  }
  for (const path of tries) {
    const rows = await sb(path)
    const hit =
      rows.find((r) => domain && normDomain(r.account_domain) === domain) ||
      rows.find((r) => name && normName(r.company_name) === name)
    if (hit) return hit
  }
  return null
}

async function matchSite(accountId, verdict) {
  const sites = await sb(
    `account_sites?select=site_id,full_address,city,state,zip,is_archived&account_id=eq.${accountId}`,
  )
  // Only the same street address: a company often has more than one building in a town, and a story about
  // a new one ("Amazon opens another same-day site in Salt Lake City") is not about the site we have there.
  const key = (street) => String(street || '').toLowerCase().match(/(\d+[a-z]?)\s+([a-z0-9]+)/)?.slice(1).join(' ')
  const wanted = key(verdict.street)
  if (!wanted) return null
  const same = sites.filter((s) => !s.is_archived && key(String(s.full_address || '').split(',')[0]) === wanted &&
    (String(s.zip || '').slice(0, 5) === String(verdict.zip || '').slice(0, 5) ||
     String(s.city || '').toLowerCase() === String(verdict.city || '').toLowerCase()))
  return same.length === 1 ? same[0] : null
}

// ── Run ───────────────────────────────────────────────────────────────────────
const place = await placeOf(ZIP)
console.log(`1. ${ZIP}: ${place.city}, ${place.state} (${place.county} County). Nearby: ${(place.nearby || []).join(', ')}`)
console.log(`   dates: ${FROM} to ${TO}`)

if (RECHECK) {
  // The stored local stories of this zip (no account), judged again from the saved page text.
  const pages = new Map()
  for (const line of readFileSync(PAGES, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      const page = JSON.parse(line)
      pages.set(page.url, page)
    } catch {
      // a broken line: skip it
    }
  }
  const stored = await sbAll(
    `automatisor_global_articles?select=article_id,article_url,title,published_date,company_name&zip=eq.${ZIP}&account_id=is.null`,
  )
  const withText = stored.filter((r) => pages.get(r.article_url)?.text)
  console.log(`2. recheck: ${stored.length} stored local stories, ${withText.length} with saved text`)
  const again = await mapLimit(withText, 8, (r) =>
    judge(
      { url: r.article_url, title: r.title || '', date: r.published_date || '', source: hostOf(r.article_url), text: pages.get(r.article_url).text },
      place,
    ),
  )
  const changes = withText
    .map((r, i) => ({ r, company: (again[i]?.company_name || '').trim() || null, owner: again[i]?.owner_name || '' }))
    .filter(({ r, company, owner }, i) => !again[i]?.error && company !== (r.company_name || null))
  for (const { r, company, owner } of changes) {
    console.log(`   ${r.article_id}  ${r.company_name || '—'}  →  ${company || '— (no operator named)'}${owner ? `  (owner: ${owner})` : ''}`)
  }
  if (INSERT) {
    for (const { r, company } of changes) {
      const body = { company_name: company, updated_at: new Date().toISOString() }
      await sb(`automatisor_global_articles?article_id=eq.${r.article_id}`, { method: 'PATCH', body, prefer: 'return=minimal' })
      await sb(`automatisor_article_categories?article_id=eq.${r.article_id}`, { method: 'PATCH', body, prefer: 'return=minimal' })
    }
    console.log(`3. wrote ${changes.length} changes`)
  } else if (changes.length) {
    console.log('3. dry run: add --insert to write them')
  }
  process.exit(0)
}

const known = new Set((await sbAll('automatisor_global_articles?select=article_url&order=article_id')).map((r) => r.article_url))
const found = (LINKS ? await linkArticles(LINKS) : await search(place)).filter((a) => a.text)
if (LINKS) console.log(`   --links: ${found.length} readable English pages from ${LINKS}`)
const fresh = found.filter((a) => !known.has(a.url))
console.log(`2. found ${found.length} articles with text; ${found.length - fresh.length} already in the table; ${fresh.length} new`)

const verdicts = await mapLimit(fresh, 8, (a) => judge(a, place))
const judged = fresh.map((a, i) => ({ article: a, verdict: verdicts[i] || { error: 'model call failed' } }))
const failed = judged.filter(({ verdict }) => verdict.error).length
const kept = judged
  .filter(({ verdict }) => verdict.local && verdict.business_event && (verdict.usefulness || 0) >= MIN_USE)
  // No company and no street: nothing to tie the story to (a market roundup). A property deal with a street but
  // no operating company (only the landlord, buyer or broker named) is kept: Market Watch shows it without buttons.
  .filter(({ verdict }) => verdict.company_name || /\d/.test(verdict.street || ''))
  .sort((x, y) => (y.verdict.usefulness || 0) - (x.verdict.usefulness || 0) || y.article.date.localeCompare(x.article.date))
// Copies of one story are left in on purpose (run.py dedupes them), but at most PER_COMPANY per story.
// One story is one street address ("3 wheeling" for "3 Wheeling Ave."), as each site names the companies
// its own way ("Sagard Real Estate", "La Caisse and Sagard"). Without a street: the company's name.
const storyKey = (v) => {
  const street = String(v.street || '').toLowerCase().match(/(\d+[a-z]?)\s+([a-z0-9]+)/)
  return street ? `street:${street[1]} ${street[2]}|${v.zip || v.city || ''}` : normName(v.company_name)
}
// A story counts against both its street and its company, as one site gives the street and another
// does not ("Liberty Systems" six times). The same headline on two links is one story.
const storyKeys = (j) => [storyKey(j.verdict), normName(j.verdict.company_name),
  `title:${String(j.article.title || '').split(/\s+[|–—]\s+/)[0].toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}`]
  .filter((k) => k && k !== 'title:')
const perCompany = new Map()
const titles = new Set()
const picked = []
for (const j of kept) {
  if (picked.length >= LIMIT) break
  const keys = storyKeys(j)
  const title = keys.find((k) => k.startsWith('title:'))
  if (title && titles.has(title)) continue
  const counted = keys.filter((k) => !k.startsWith('title:'))
  if (counted.some((k) => (perCompany.get(k) || 0) >= PER_COMPANY)) continue
  for (const k of counted) perCompany.set(k, (perCompany.get(k) || 0) + 1)
  if (title) titles.add(title)
  picked.push(j)
}
console.log(`3. local business news (usefulness ${MIN_USE}+): ${kept.length} of ${fresh.length}; keeping ${picked.length}`)
if (failed) {
  console.log(`   ${failed} model calls failed. Run again to check them (the others are saved).`)
  if (INSERT) {
    console.error('   Not inserting while some articles are unchecked: the best ones may be among them.')
    process.exit(1)
  }
}

const rows = []
for (const { article, verdict } of picked) {
  const account = await matchAccount(verdict)
  const site = account ? await matchSite(account.account_id, verdict) : null
  rows.push({
    row: {
      article_url: article.url,
      title: article.title,
      published_date: article.date || null,
      account_id: account?.account_id || null,
      site_id: site?.site_id || null,
      company_name: account?.company_name || verdict.company_name || null,
      street: verdict.street || null,
      city: site?.city || verdict.city || null,
      state: site?.state || verdict.state || null,
      zip: site?.zip || verdict.zip || null,
      image_url: /^https:\/\//.test(article.image) ? article.image : null,
      // Required column: the pipeline adds the categories later (automatisor_article_categories).
      category_ids: [],
    },
    verdict,
    article,
    match: account ? `account ${account.company_name}${site ? ` · site ${site.full_address}` : ' · no site'}` : 'no account',
  })
}
console.log(`5. matched to an account: ${rows.filter((r) => r.row.account_id).length} of ${rows.length}; to a site: ${rows.filter((r) => r.row.site_id).length}`)

// Report
// With milliseconds: --links runs can finish within the same second and would overwrite each other's report.
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23)
const outFile = resolve(OUTPUT, LINKS ? `links-zip-${ZIP}-${stamp}.json` : `from-zip-${ZIP}.json`)
writeFileSync(
  outFile,
  JSON.stringify(
    {
      zip: ZIP, place, from: FROM, to: TO, at: stamp, insert: INSERT,
      rows: rows.map((r) => ({ ...r.row, why: r.verdict.reason, usefulness: r.verdict.usefulness, match: r.match, query: r.article.query })),
      not_kept: judged
        .filter((j) => !picked.includes(j))
        .map(({ article, verdict }) => ({ url: article.url, title: article.title, date: article.date, local: verdict.local, business_event: verdict.business_event, usefulness: verdict.usefulness, reason: verdict.reason || verdict.error })),
    },
    null,
    1,
  ),
)
const md = [
  `# Local news for ${ZIP} (${place.city}, ${place.state}), ${FROM} to ${TO}`,
  '',
  `Found ${found.length} articles; ${fresh.length} new; ${kept.length} local business news; ${picked.length} kept.`,
  '',
  '| # | Date | Title | Company | Place | Account / site | Use |',
  '|---|---|---|---|---|---|---|',
  ...rows.map((r, i) => `| ${i + 1} | ${r.row.published_date || ''} | [${r.row.title.replace(/\|/g, '/')}](${r.row.article_url}) (${hostOf(r.row.article_url)}) | ${r.row.company_name || '—'} | ${[r.row.street, r.row.city, r.row.state, r.row.zip].filter(Boolean).join(', ')} | ${r.match} | ${r.verdict.usefulness} |`),
  '',
  '## Why each was kept',
  ...rows.map((r, i) => `${i + 1}. ${r.verdict.reason}`),
]
writeFileSync(outFile.replace(/\.json$/, '.md'), md.join('\n'))
console.log(`   saved ${outFile.replace(`${ROOT}/`, '')} and .md`)

if (INSERT && rows.length) {
  const inserted = await sb('automatisor_global_articles?on_conflict=article_url', {
    method: 'POST',
    body: rows.map((r) => r.row),
    prefer: 'resolution=ignore-duplicates,return=representation',
  })
  for (const r of rows) {
    appendFileSync(PAGES, `${JSON.stringify({ url: r.article.url, text: r.article.text, title: r.article.title, publishedDate: r.article.publishedAt })}\n`)
  }
  console.log(`6. inserted ${inserted.length} rows. Article ids:`)
  console.log(inserted.map((r) => r.article_id).join(' '))
  writeFileSync(outFile, JSON.stringify({ ...JSON.parse(readFileSync(outFile, 'utf8')), article_ids: inserted.map((r) => r.article_id) }, null, 1))
}

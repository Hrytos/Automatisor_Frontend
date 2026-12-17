import { apiPost } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'
import { logoUrlForDomain } from '../utils/logo.js'
import { KIND_IN_SUB_TYPE, SPEC_N, labelFor, v2ChipValue } from '../features/news-feed/categories.js'
import { matchLocalStory, sameCompanyName } from '../features/news-feed/feedModel.js'

/**
 * Everything the Market Watch page (news feed) needs, in one load.
 *
 * Every article is in the feed. Its signals come from automatisor_article_categories; an article
 * with no row there shows with no signal chips.
 *
 * Returns:
 *   articles   [{ id, url, host, title, summary, image, date, accountId, siteId, company, place, signals[], alsoIn[] }]
 *              accountId is null for a local story (found by zip code, not tied to an account); place is the
 *              { street, city, state, zip } stored on the article row.
 *              One per story: copies of the same story on other sites (automatisor_global_articles.duplicates)
 *              are left out, their signals are added to the main article, and their links are in alsoIn.
 *   accounts   Map account_id → { id, name, domain, logo }
 *   sites      Map site_id → { id, accountId, address, city, state, zip }
 *   sitesByAccount  Map account_id → site[]
 *   team       { accountIds: Set, siteIds: Set }
 *   userZip    the zip code on the user's profile, or ''
 */
/** The team's accounts and facilities as one string ({ accountIds, siteIds } sets, as in loadNewsFeed's team). */
export function teamListKey(team) {
  const sorted = (ids) => [...(ids || [])].map(String).sort().join(',')
  return `${sorted(team?.accountIds)}|${sorted(team?.siteIds)}`
}

/**
 * teamListKey of the team's accounts and facilities as they are now: two small reads. Market Watch
 * compares it when it is opened again, and loads again when an account or facility was added or
 * removed anywhere (Accounts, Facilities, Discover, a CSV upload, a teammate).
 */
export async function loadTeamListKey() {
  const teamId = await getTeamId()
  const lists = await apiPost('/news-feed/team-lists', { teamId })
  return teamListKey({
    accountIds: new Set(lists?.accountIds || []),
    siteIds: new Set(lists?.siteIds || []),
  })
}

export async function loadNewsFeed() {
  const teamId = await getTeamId()
  // One backend read; the rows are shaped here (labels and merge rules are shared with the page).
  const data = await apiPost('/news-feed/bundle', { teamId })
  const specV2 = data?.specs || []
  const categoryRows = data?.categoryRows || []
  const userZip = String(data?.userZip || '').trim()

  const specById = new Map(specV2.map((row) => [row.spec_id, row]))
  const signalsByArticle = new Map()
  for (const row of categoryRows) {
    // Every tag has a v2 spec_id (checked 2026-12-03); a row without one is not shown.
    const signal = row.spec_id ? v2Signal(row, specById.get(row.spec_id)) : null
    if (!signal) continue
    signalsByArticle.set(row.article_id, [...(signalsByArticle.get(row.article_id) || []), signal])
  }

  // Every article, with or without tags: a story with no tags shows with no signal chips.
  const articleRows = data?.articles || []
  const accountRows = data?.accountRows || []
  const siteRows = data?.siteRows || []
  const teamAccounts = data?.teamAccounts || []
  const teamSites = data?.teamSites || []

  await linkLocalStories(articleRows, teamAccounts, teamSites, accountRows, siteRows, data?.teamAccountRows || [])

  const accounts = new Map(
    accountRows.map((row) => [
      row.account_id,
      {
        id: row.account_id,
        name: row.company_name || '',
        domain: row.account_domain || '',
        logo: logoUrlForDomain(row.account_domain),
      },
    ]),
  )

  const sites = new Map()
  const sitesByAccount = new Map()
  for (const row of siteRows) {
    if (row.is_archived) continue
    const site = {
      id: row.site_id,
      accountId: row.account_id,
      address: row.full_address || '',
      city: row.city || '',
      state: row.state || '',
      zip: row.zip || '',
      point: mapPoint(row.gps),
    }
    sites.set(site.id, site)
    sitesByAccount.set(site.accountId, [...(sitesByAccount.get(site.accountId) || []), site])
  }

  const allArticles = articleRows.map((row) => ({
    id: row.article_id,
    url: row.article_url,
    host: hostOf(row.article_url),
    title: row.title || '',
    summary: row.summary || '',
    image: /^https:\/\//i.test(row.image_url || '') ? row.image_url : '',
    date: row.published_date || '',
    accountId: row.account_id || null,
    siteId: row.site_id && sites.has(row.site_id) ? row.site_id : null,
    company: accounts.get(row.account_id)?.name || row.company_name || '',
    place: { street: row.street || '', city: row.city || '', state: row.state || '', zip: row.zip || '' },
    signals: signalsByArticle.get(row.article_id) || [],
    duplicates: row.duplicates ?? null,
  }))
  const articles = mergeDuplicates(allArticles)

  return {
    articles,
    accounts,
    sites,
    sitesByAccount,
    team: {
      accountIds: new Set(teamAccounts.map((row) => row.account_id)),
      siteIds: new Set(teamSites.map((row) => row.site_id)),
    },
    userZip,
  }
}

/**
 * A local story has no account on its article row. When the team has since added its company (Save or
 * Add account on Market Watch, or anywhere else), the story is linked to that account here, and to the
 * facility when the street matches (matchLocalStory), so it shows as "Your account" or "Your facility".
 * Only the loaded rows change: the shared article row is not written. The linked accounts and sites are
 * added to accountRows and siteRows.
 */
async function linkLocalStories(articleRows, teamAccounts, teamSites, accountRows, siteRows, teamAccountRows) {
  const local = articleRows.filter((row) => !row.account_id && row.company_name)
  if (!local.length || !teamAccounts.length) return
  const named = teamAccountRows.filter((row) =>
    local.some((story) => sameCompanyName(story.company_name, row.company_name)),
  )
  if (!named.length) return
  const teamSiteIds = new Set(teamSites.map((row) => row.site_id))
  const namedSiteRows = (
    (await apiPost('/news-feed/sites-for-accounts', { accountIds: named.map((row) => row.account_id) })) || []
  ).filter((row) => teamSiteIds.has(row.site_id) && !row.is_archived)

  const accounts = named.map((row) => ({ id: row.account_id, name: row.company_name }))
  const sites = namedSiteRows.map((row) => ({
    id: row.site_id,
    accountId: row.account_id,
    address: row.full_address,
    zip: row.zip,
  }))
  const haveAccounts = new Set(accountRows.map((row) => row.account_id))
  const haveSites = new Set(siteRows.map((row) => row.site_id))
  for (const row of local) {
    const link = matchLocalStory({ company: row.company_name, street: row.street, zip: row.zip }, accounts, sites)
    if (!link) continue
    row.account_id = link.accountId
    row.site_id = link.siteId
    if (!haveAccounts.has(link.accountId)) {
      accountRows.push(named.find((r) => r.account_id === link.accountId))
      haveAccounts.add(link.accountId)
    }
    if (link.siteId && !haveSites.has(link.siteId)) {
      siteRows.push(namedSiteRows.find((r) => r.site_id === link.siteId))
      haveSites.add(link.siteId)
    }
  }
}

/**
 * A tag on the v2 spec (automatisor_category_spec). It is shown like the v1 category it replaced.
 * For automation and software the kind is the sub type and the vendor is the value.
 */
function v2Signal(row, specRow) {
  const n = SPEC_N[row.spec_id]
  if (!n || !specRow) return null
  const kindFirst = KIND_IN_SUB_TYPE.has(row.spec_id)
  const dataType = kindFirst ? 'enum' : specRow.data_type || 'enum'
  return {
    n,
    name: `${row.category_name}/${row.sub_type_category}`,
    label: labelFor(n, row.sub_type_category),
    group: specRow.feed_group || '',
    dataType,
    status: row.category_status || 'unknown',
    value: kindFirst ? row.sub_type_category : row.category_value,
    // The short chip text (null: the usual value format).
    display: kindFirst ? null : v2ChipValue(row.spec_id, row.sub_type_category, row.category_value, dataType),
    vendor: kindFirst ? row.category_value : null,
    text: row.category_value_text || '',
  }
}

/**
 * One article per story. A copy ({ duplicate_of }) is never shown on its own: its signals go to the
 * main article (the main article's own signal wins for the same category), and a main article with no
 * facility takes a copy's facility. alsoIn lists the copies' links. While a run is on, a new copy can be
 * finished before its main article (loadArticles): it is hidden until the main article is shown.
 */
function mergeDuplicates(all) {
  const byId = new Map(all.map((a) => [a.id, a]))
  const copiesOf = new Map()
  for (const a of all) {
    const mainId = a.duplicates?.duplicate_of
    if (mainId && byId.has(mainId)) copiesOf.set(mainId, [...(copiesOf.get(mainId) || []), a])
  }
  const out = []
  for (const a of all) {
    if (a.duplicates?.duplicate_of) continue
    const copies = copiesOf.get(a.id) || []
    const signals = [...a.signals]
    for (const copy of copies) {
      for (const signal of copy.signals) {
        if (!signals.some((own) => own.name === signal.name)) signals.push(signal)
      }
    }
    const listed = Array.isArray(a.duplicates) ? a.duplicates : []
    const alsoIn = listed
      .filter((d) => /^https?:\/\//i.test(d.url || ''))
      .map((d) => ({ url: d.url, host: d.host || hostOf(d.url), title: d.title || '' }))
    const rest = { ...a }
    delete rest.duplicates
    out.push({
      ...rest,
      siteId: a.siteId || copies.find((c) => c.siteId)?.siteId || null,
      signals: signals.sort((x, y) => x.n - y.n),
      alsoIn,
    })
  }
  return out
}

/** { lat, lon } from a stored map position, or null (no position, or not numbers). */
function mapPoint(gps) {
  const lat = Number(gps?.latitude)
  const lon = Number(gps?.longitude)
  return Number.isFinite(lat) && Number.isFinite(lon) && (lat || lon) ? { lat, lon } : null
}

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

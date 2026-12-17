import { milesBetween } from './zipLocation.js'

/**
 * Turns the loaded data into the ordered posts of one feed.
 * Each post: { key, article, account, site, kind, miles, section }
 *   kind     'facility'  the article is about one facility
 *            'company'   the article is about the company, with no place of its own (My accounts only)
 *            'place'     a story with no known facility, placed by its own zip code (a city's zip when it
 *                        names only a city: pipeline/city_zip.py stores it)
 *   section  the divider the post sits under
 */

const BANDS = [
  { max: 10, label: 'Within 10 miles' },
  { max: 25, label: '10–25 miles away' },
  { max: 50, label: '25–50 miles away' },
  { max: 100, label: '50–100 miles away' },
  { max: 250, label: '100–250 miles away' },
  { max: 500, label: '250–500 miles away' },
  { max: 1000, label: '500–1,000 miles away' },
  { max: Infinity, label: 'More than 1,000 miles away' },
]

const newestFirst = (a, b) => (b.article.date || '').localeCompare(a.article.date || '')

/** Map site_id → { lat, lon } for every facility: its map position, else the middle of its zip code. */
export function sitePoints(data, locate) {
  const points = new Map()
  for (const site of data.sites.values()) {
    // The site's own map position; the middle of its zip code only when it has none (a zip can be
    // miles across: 2.4 mi off on average, up to 21 mi, measured 2026-12-03).
    const point = site.point || locate(site.zip)
    if (point) points.set(site.id, point)
  }
  return points
}

/**
 * Map article id → { lat, lon } for stories placed by the zip on the article row (the street's zip, or the
 * city's when the story names only a city). An article with a site is placed at that site.
 */
export function placePoints(data, locate) {
  const points = new Map()
  for (const article of data.articles) {
    if (article.siteId || !article.place?.zip) continue
    const point = locate(article.place.zip)
    if (point) points.set(article.id, point)
  }
  return points
}

/**
 * Near me: nearest first, spreading outward in distance bands. Inside a band the latest
 * article comes first. A story is placed only by its own place: its facility, else its zip (or its
 * city's zip). Company-wide news with no place is not placed: never at the company's nearest facility.
 */
export function nearbyPosts(data, points, origin, storyPoints = new Map()) {
  const milesBySite = new Map()
  for (const [siteId, point] of points) milesBySite.set(siteId, milesBetween(origin, point))

  const posts = []
  let unplaced = 0
  for (const article of data.articles) {
    let post = null
    if (article.siteId && milesBySite.has(article.siteId)) {
      post = { kind: 'facility', site: data.sites.get(article.siteId), miles: milesBySite.get(article.siteId) }
    } else if (storyPoints.has(article.id)) {
      // Its own place first: a story about one facility is not placed at the company's nearest site.
      post = { kind: 'place', site: null, miles: milesBetween(origin, storyPoints.get(article.id)) }
    }
    if (!post) {
      unplaced += 1
      continue
    }
    const band = BANDS.findIndex((b) => post.miles <= b.max)
    posts.push({
      ...post,
      key: article.id,
      article,
      account: data.accounts.get(article.accountId) || null,
      band,
      section: BANDS[band].label,
    })
  }
  posts.sort((a, b) => a.band - b.band || newestFirst(a, b) || a.miles - b.miles)
  return { posts, unplaced }
}

/**
 * My accounts: articles about the team's accounts or facilities, latest first, under month dividers.
 * `mine` tells whether the facility itself is in the team's list.
 */
export function teamPosts(data) {
  const { accountIds, siteIds } = data.team
  const posts = []
  for (const article of data.articles) {
    const ownSite = Boolean(article.siteId && siteIds.has(article.siteId))
    if (!ownSite && !accountIds.has(article.accountId)) continue
    posts.push({
      key: article.id,
      article,
      account: data.accounts.get(article.accountId) || null,
      // A facility that is not in account_sites yet has its address on the article: 'place'.
      kind: article.siteId ? 'facility' : article.place?.street ? 'place' : 'company',
      site: article.siteId ? data.sites.get(article.siteId) : null,
      mine: ownSite,
      miles: null,
      section: monthLabel(article.date),
    })
  }
  posts.sort(newestFirst)
  return posts
}

function monthLabel(day) {
  if (!day) return 'Date unknown'
  return new Date(`${day.slice(0, 10)}T12:00:00`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
}

export function matchesGroups(post, groups) {
  if (!groups.size) return true
  return post.article.signals.some((signal) => groups.has(signal.group))
}

export function dateLabel(day) {
  if (!day) return 'Date unknown'
  return new Date(`${day.slice(0, 10)}T12:00:00`).toLocaleDateString('en-US', {
    month: 'short',
    year: 'numeric',
  })
}

export function milesLabel(miles) {
  if (miles == null) return ''
  if (miles < 1) return 'Under 1 mi'
  return `${Math.round(miles).toLocaleString()} mi`
}

/** True for an http(s) link; other values are not used as links. */
export const isWebUrl = (url) => /^https?:\/\//i.test(url || '')

/** "2026-10" for a post's article date, or "unknown" with no date. */
export const monthKey = (day) => (day ? day.slice(0, 7) : 'unknown')

const SHORT_MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * The timeline beside the feed: years (newest first), each with its months and the index of
 * the first post in that month. In "Near me" the posts are not in date order, so the first
 * post of a month is its nearest one.
 */
export function buildTimeline(posts) {
  const months = new Map()
  posts.forEach((post, i) => {
    const key = monthKey(post.article.date)
    if (key === 'unknown') return // stories with no date are not on the timeline
    const m = months.get(key)
    if (m) m.count += 1
    else months.set(key, { key, firstIdx: i, count: 1 })
  })
  const keys = [...months.keys()].sort((a, b) => b.localeCompare(a))
  const years = []
  for (const key of keys) {
    const year = key.slice(0, 4)
    const m = months.get(key)
    let y = years[years.length - 1]
    if (!y || y.year !== year) {
      y = { year, firstIdx: m.firstIdx, count: 0, months: [] }
      years.push(y)
    }
    y.firstIdx = Math.min(y.firstIdx, m.firstIdx)
    y.count += m.count
    y.months.push({ ...m, label: SHORT_MONTH[Number(key.slice(5, 7)) - 1] })
  }
  return years
}

/** How far "near you" reaches, in miles. */
export const NEAR_MILES = 50

/**
 * Market Watch: stories about the team's accounts and facilities, plus stories about facilities
 * within NEAR_MILES of the user's zip code. A story that is both counts as the team's.
 * All of them latest first, under month dividers.
 * Each post gets `reason`: 'facility' (a team facility), 'account' (a team account) or 'near'.
 */
export function marketPosts(data, points, origin, storyPoints) {
  const out = new Map()
  for (const post of teamPosts(data)) {
    out.set(post.key, { ...post, reason: post.mine ? 'facility' : 'account', inTeam: true })
  }
  if (points && origin) {
    for (const post of nearbyPosts(data, points, origin, storyPoints).posts) {
      if (post.miles > NEAR_MILES) continue
      const own = out.get(post.key)
      if (own) {
        // Also near: keep the distance to show it.
        if (own.miles == null) out.set(post.key, { ...own, miles: post.miles, site: own.site || post.site })
        continue
      }
      out.set(post.key, { ...post, reason: 'near', section: monthLabel(post.article.date) })
    }
  }
  return [...out.values()].sort(newestFirst)
}

/** Why a story is in Market Watch: "Your facility", "Your account" or "Near you · 12 mi". */
export function reasonLabel(post) {
  if (post.reason === 'facility') return 'Your facility'
  if (post.reason === 'account') return 'Your account'
  if (post.reason === 'near') return ['Near you', milesLabel(post.miles)].filter(Boolean).join(' · ')
  return ''
}

/**
 * The address "Add facility" opens on the Discover map: a known facility's address, or the street address the
 * story names. Empty when the story has no street (a city alone is not a facility).
 */
export function facilityAddress(post) {
  if (post?.kind === 'facility' && post.site?.address) return post.site.address
  const p = post?.article?.place || {}
  if (!p.street) return ''
  return [p.street, p.city, [p.state, p.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')
}

/**
 * What can be done for one post: { addAccount, addFacility } (each true or false).
 * Add account: a story near you that names its company. A story that names only a building (a property deal
 * with the buyer not disclosed) has no company, and a team account is already added.
 * Add facility: any story whose site the team has not saved or researched ("Near you", and "Your account" at
 * one of the account's other sites). It needs the article's site (site_id): newsfeed-main-prod/link_sites.py
 * gives one to every article whose full address Google confirms, creating the account and site when needed.
 */
export function actionsFor(post) {
  if (!post || post.reason === 'facility') return { addAccount: false, addFacility: false }
  return {
    addAccount: post.reason === 'near' && Boolean(post.account?.name || post.article.company),
    addFacility: Boolean(post.article.siteId && post.site?.address),
  }
}

const NAME_STOP = new Set(['inc', 'llc', 'ltd', 'corp', 'corporation', 'co', 'company', 'the', 'group', 'holdings', 'and'])

function nameWords(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1 && !NAME_STOP.has(word))
}

/** The same company when every word of the shorter name is in the longer ("Skyworks" and "Skyworks Solutions Inc"). */
export function sameCompanyName(a, b) {
  const left = nameWords(a)
  const right = nameWords(b)
  if (!left.length || !right.length) return false
  const [short, long] = left.length <= right.length ? [left, new Set(right)] : [right, new Set(left)]
  return short.every((word) => long.has(word))
}

const DIRECTIONS = new Set(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw', 'north', 'south', 'east', 'west',
  'northeast', 'northwest', 'southeast', 'southwest'])

/**
 * "123 N. Main St." → "123 main": the house number and the first street word that is not a direction,
 * so "12733 S. 4000 W." and Google's "12733 4000 W" match. Same rule as newsfeed-main-prod/review_articles.py.
 */
function streetKey(street) {
  const words = String(street || '').toLowerCase().match(/[a-z0-9]+/g) || []
  const at = words.findIndex((word) => /^\d+[a-z]?$/.test(word))
  if (at < 0) return ''
  const next = words.slice(at + 1).find((word) => !DIRECTIONS.has(word))
  return next ? `${words[at]} ${next}` : ''
}

/** The 5-digit zip code: the zip column, or the last one in the address. */
function zip5(zip, address = '') {
  return String(zip || '').match(/\d{5}/)?.[0] || (String(address).match(/\b\d{5}\b/g) || []).pop() || ''
}

/**
 * A local story (no account on the article) about a company the team has added since, from Market Watch or
 * anywhere else: { accountId, siteId } of the team's account, and of its facility when the street and zip
 * match; null when the team does not have the company. The company names must match.
 *
 *   story      { company, street, zip }
 *   accounts   the team's accounts [{ id, name }]
 *   sites      the team's facilities [{ id, accountId, address, zip }]
 */
export function matchLocalStory(story, accounts, sites) {
  if (!story?.company) return null
  const named = accounts.filter((account) => sameCompanyName(story.company, account.name))
  if (!named.length) return null
  const ids = new Set(named.map((account) => account.id))
  const key = streetKey(story.street)
  const zip = zip5(story.zip)
  const site =
    key && zip
      ? sites.find((s) => ids.has(s.accountId) && streetKey(s.address) === key && zip5(s.zip, s.address) === zip)
      : null
  return site ? { accountId: site.accountId, siteId: site.id } : { accountId: named[0].id, siteId: null }
}

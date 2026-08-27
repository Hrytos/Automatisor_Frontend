/**
 * Backfill automatisor_chatbot identity (topic, account_id, site_id, icp_id, signal)
 * from session_meta lookup keys, transcript address / sqft / company / signal matches.
 *
 *   node scripts/backfill-chatbot-identity.mjs
 */
import { createSupabaseClient, loadEnvLocal } from './lib/scriptEnv.mjs'

loadEnvLocal()
const sb = createSupabaseClient()

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function isUuid(value) {
  return UUID_RE.test(String(value || '').trim())
}

function transcript(messages) {
  return (Array.isArray(messages) ? messages : [])
    .filter((m) => m?.role === 'user' || m?.role === 'assistant')
    .map((m) => String(m.content || ''))
    .join('\n')
}

function messageCount(messages) {
  return (Array.isArray(messages) ? messages : []).filter(
    (m) => m?.role === 'user' || m?.role === 'assistant',
  ).length
}

function lookupKeyFromMessages(messages) {
  const meta = (Array.isArray(messages) ? messages : []).find((m) => m?.role === 'session_meta')
  return String(meta?.lookup_key || meta?.metadata?.lookup_key || '').trim()
}

function parseLookup(key) {
  const parts = String(key || '').split('|')
  return {
    oldTopic: parts[0] || '',
    accountId: parts[1] || '',
    contextScope: parts[2] || '',
    topicRef: parts[3] || '',
    siteRef: parts[4] || '',
  }
}

function identityComplete(row) {
  const t = row.topic
  if (t === 'Account signals') return !!(row.account_id && row.signal)
  if (t === 'Facility Signals') return !!(row.site_id && row.signal)
  if (t === 'Fitment') return !!row.site_id
  if (t === 'icp') return !!row.icp_id
  if (t === 'facility ICP') return !!(row.icp_id && row.site_id)
  if (t === 'messaging signals' || t === 'messaging strategy') return !!row.account_id
  if (t === 'facility report') return !!(row.account_id && row.site_id)
  return false
}

function identityFromLookup(parsed) {
  const account_id = isUuid(parsed.accountId) ? parsed.accountId : null
  const siteRef = isUuid(parsed.siteRef) ? parsed.siteRef : null
  const topicRefUuid = isUuid(parsed.topicRef) ? parsed.topicRef : null
  const old = parsed.oldTopic
  const ref = parsed.topicRef || ''
  const scope = parsed.contextScope || ''

  if (old === 'messaging') {
    const strategy = /:strategy$/i.test(ref)
    return {
      topic: strategy ? 'messaging strategy' : 'messaging signals',
      account_id,
      site_id: null,
      icp_id: null,
      signal: null,
    }
  }

  if (old === 'fitment') {
    return {
      topic: 'Fitment',
      account_id,
      site_id: siteRef || topicRefUuid,
      icp_id: null,
      signal: null,
    }
  }

  if (old === 'facility_report') {
    return {
      topic: 'facility report',
      account_id,
      site_id: siteRef || topicRefUuid,
      icp_id: null,
      signal: null,
    }
  }

  if (old === 'icp') {
    if (ref.startsWith('draft:')) return null
    const scoped = scope.replace(/^icp_segment:/, '').split(':').filter(Boolean)
    const refParts = ref.split(':').filter(Boolean)
    if (refParts.length === 2 && isUuid(refParts[0]) && isUuid(refParts[1])) {
      return {
        topic: 'facility ICP',
        account_id,
        site_id: refParts[1],
        icp_id: refParts[0],
        signal: null,
      }
    }
    if (scoped.length >= 2 && isUuid(scoped[0]) && isUuid(scoped[1])) {
      return {
        topic: 'facility ICP',
        account_id,
        site_id: scoped[1],
        icp_id: scoped[0],
        signal: null,
      }
    }
    const icp_id = topicRefUuid || (isUuid(scoped[0]) ? scoped[0] : null)
    return {
      topic: 'icp',
      account_id,
      site_id: null,
      icp_id,
      signal: null,
    }
  }

  if (old === 'signal') {
    const site_id = siteRef || (scope !== 'account' && topicRefUuid ? topicRefUuid : null)
    if (site_id) {
      return {
        topic: 'Facility Signals',
        account_id,
        site_id,
        icp_id: null,
        signal: null,
      }
    }
    return {
      topic: 'Account signals',
      account_id,
      site_id: null,
      icp_id: null,
      signal: null,
    }
  }

  return null
}

function collectSignalNames(node, into = []) {
  if (!node) return into
  if (Array.isArray(node)) {
    for (const item of node) collectSignalNames(item, into)
    return into
  }
  if (typeof node === 'object') {
    if (typeof node.signal === 'string' && node.signal.trim()) into.push(node.signal.trim())
    for (const value of Object.values(node)) collectSignalNames(value, into)
  }
  return into
}

function parseSqftMentions(text) {
  const out = []
  const re = /([\d.,]+)\s*(million\s+)?sq(?:uare)?\s*ft/gi
  let match
  while ((match = re.exec(String(text || '')))) {
    const raw = Number(String(match[1]).replace(/,/g, ''))
    if (!Number.isFinite(raw) || raw <= 0) continue
    out.push(match[2] ? Math.round(raw * 1_000_000) : Math.round(raw))
  }
  return [...new Set(out)]
}

function extractNumbers(value, into = []) {
  if (value == null) return into
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value >= 1000) into.push(value)
    return into
  }
  if (typeof value === 'string') {
    for (const m of value.matchAll(/[\d,.]+/g)) {
      const n = Number(m[0].replace(/,/g, ''))
      if (Number.isFinite(n) && n >= 1000) into.push(n)
    }
    return into
  }
  if (Array.isArray(value)) {
    for (const item of value) extractNumbers(item, into)
    return into
  }
  if (typeof value === 'object') {
    for (const nested of Object.values(value)) extractNumbers(nested, into)
  }
  return into
}

function numbersClose(a, b) {
  const diff = Math.abs(a - b)
  return diff <= 5000 || diff / Math.max(a, b) < 0.03
}

function matchSite(text, sites) {
  const hay = String(text || '')
  if (!hay.trim()) return null
  let best = null
  let bestLen = 0
  for (const site of sites) {
    const street = String(site.street || '').trim()
    const full = String(site.full_address || '').trim()
    const candidates = [full, street].filter((s) => s.length >= 8)
    for (const needle of candidates) {
      if (hay.toLowerCase().includes(needle.toLowerCase()) && needle.length > bestLen) {
        best = site
        bestLen = needle.length
      }
    }
  }
  return best
}

function uniqueHit(hits) {
  const ids = [...new Set(hits.map((s) => s.site_id))]
  return ids.length === 1 ? hits[0] : null
}

function matchSiteByCity(text, sites) {
  const hay = String(text || '').toLowerCase()
  const hits = []
  for (const site of sites) {
    const city = String(site.city || '').trim()
    if (city.length >= 4 && hay.includes(city.toLowerCase())) hits.push(site)
  }
  return uniqueHit(hits)
}

function matchSiteBySqft(text, sites, researchBySite) {
  const mentions = parseSqftMentions(text)
  if (!mentions.length) return null
  const hits = []
  for (const site of sites) {
    const nums = extractNumbers(researchBySite.get(site.site_id))
    if (mentions.some((n) => nums.some((s) => numbersClose(s, n)))) hits.push(site)
  }
  return uniqueHit(hits)
}

function matchCompany(text, accounts) {
  const hay = String(text || '').toLowerCase()
  const hits = (accounts || []).filter((a) => {
    const name = String(a.company_name || '').trim()
    return name.length >= 3 && hay.includes(name.toLowerCase())
  })
  return hits.length === 1 ? hits[0] : null
}

function matchSignalName(text, names) {
  const hay = String(text || '').toLowerCase()
  let best = null
  let bestLen = 0
  for (const name of names || []) {
    const n = String(name || '').trim()
    if (n.length >= 8 && hay.includes(n.toLowerCase()) && n.length > bestLen) {
      best = n
      bestLen = n.length
    }
  }
  return best
}

function matchIcp(text, segments) {
  const hay = String(text || '').toLowerCase()
  const hits = []
  for (const seg of segments || []) {
    const name = String(seg.segment_name || '').trim()
    if (name && hay.includes(name.toLowerCase())) hits.push(seg)
  }
  return hits.length === 1 ? hits[0] : null
}

async function loadTeamSites(teamId) {
  const { data: links, error: linkErr } = await sb
    .from('automatisor_team_site')
    .select('account_id, site_id')
    .eq('team_id', teamId)
  if (linkErr) throw linkErr
  const ids = [...new Set((links || []).map((l) => l.site_id).filter(Boolean))]
  const accountIds = [...new Set((links || []).map((l) => l.account_id).filter(Boolean))]
  if (!ids.length) return { sites: [], accounts: [], researchBySite: new Map() }

  const [{ data: sites, error: siteErr }, { data: accounts, error: accErr }, { data: research, error: resErr }] =
    await Promise.all([
      sb.from('account_sites').select('site_id, account_id, full_address, street, city, state').in('site_id', ids),
      accountIds.length
        ? sb.from('accounts').select('account_id, company_name').in('account_id', accountIds)
        : Promise.resolve({ data: [], error: null }),
      sb.from('automatisor_site_research').select('site_id, site_level_context, site_report').in('site_id', ids),
    ])
  if (siteErr) throw siteErr
  if (accErr) throw accErr
  if (resErr) console.warn('site research load failed', resErr.message)

  return {
    sites: sites || [],
    accounts: accounts || [],
    researchBySite: new Map((research || []).map((row) => [row.site_id, row])),
  }
}

async function loadTeamIcps(teamId) {
  const { data, error } = await sb
    .from('ABM_poc_icp')
    .select('icp_id, team_id, segment_name, matches, metadata')
    .eq('team_id', teamId)
  if (error) throw error
  return data || []
}

async function loadTeamSignalNames(teamId) {
  const { data, error } = await sb
    .from('automatisor_team_account_data')
    .select('account_id, account_level_signals')
    .eq('team_id', teamId)
  if (error) {
    console.warn('account signals load failed', error.message)
    return new Map()
  }
  const byAccount = new Map()
  for (const row of data || []) {
    byAccount.set(row.account_id, collectSignalNames(row.account_level_signals))
  }
  return byAccount
}

async function loadSiteSignalNames(teamId) {
  const { data, error } = await sb
    .from('automatisor_team_site_data')
    .select('site_id, facility_level_signals')
    .eq('team_id', teamId)
  if (error) {
    console.warn('site signals load failed', error.message)
    return new Map()
  }
  const bySite = new Map()
  for (const row of data || []) {
    bySite.set(row.site_id, collectSignalNames(row.facility_level_signals))
  }
  return bySite
}

function mergePatch(row, patch) {
  if (!patch) return null
  const next = {
    topic: patch.topic || row.topic,
    account_id: patch.account_id ?? row.account_id ?? null,
    site_id: patch.site_id ?? row.site_id ?? null,
    icp_id: patch.icp_id ?? row.icp_id ?? null,
    signal: patch.signal ?? row.signal ?? null,
  }
  if (next.topic === 'icp') next.site_id = null
  if (
    next.topic === 'Account signals' ||
    next.topic === 'messaging signals' ||
    next.topic === 'messaging strategy'
  ) {
    next.site_id = null
  }
  if (
    next.topic === row.topic &&
    next.account_id === row.account_id &&
    next.site_id === row.site_id &&
    next.icp_id === row.icp_id &&
    next.signal === row.signal
  ) {
    return null
  }
  return next
}

function singletonKey(row) {
  if (row.topic === 'facility report') return null
  return [
    row.user_id,
    row.team_id,
    row.topic,
    row.account_id || '',
    row.site_id || '',
    row.icp_id || '',
    row.signal || '',
  ].join('|')
}

const { data: chats, error: chatErr } = await sb
  .from('automatisor_chatbot')
  .select('session_id, topic, site_id, account_id, icp_id, signal, messages, team_id, user_id, title, updated_at')
  .order('updated_at', { ascending: false })
if (chatErr) throw chatErr

const teamCache = new Map()
async function teamContext(teamId) {
  if (teamCache.has(teamId)) return teamCache.get(teamId)
  const [sitePack, icps, accountSignals, siteSignals] = await Promise.all([
    loadTeamSites(teamId),
    loadTeamIcps(teamId),
    loadTeamSignalNames(teamId),
    loadSiteSignalNames(teamId),
  ])
  const ctx = { ...sitePack, icps, accountSignals, siteSignals }
  teamCache.set(teamId, ctx)
  return ctx
}

let updated = 0
let skipped = 0
let failed = 0
const byId = new Map((chats || []).map((row) => [row.session_id, { ...row }]))

for (const row of chats || []) {
  if (identityComplete(row)) {
    skipped += 1
    continue
  }

  const text = transcript(row.messages)
  const parsed = parseLookup(lookupKeyFromMessages(row.messages))
  let patch = parsed.oldTopic ? identityFromLookup(parsed) : null
  const ctx = row.team_id
    ? await teamContext(row.team_id)
    : {
        sites: [],
        accounts: [],
        researchBySite: new Map(),
        icps: [],
        accountSignals: new Map(),
        siteSignals: new Map(),
      }

  const oldTopic = parsed.oldTopic || row.topic
  const siteHit =
    matchSite(text, ctx.sites) ||
    matchSiteBySqft(text, ctx.sites, ctx.researchBySite) ||
    matchSiteByCity(text, ctx.sites)
  const companyHit = matchCompany(text, ctx.accounts)
  const treatAsIcp = oldTopic === 'icp' || oldTopic === 'facility ICP' || patch?.topic === 'icp' || patch?.topic === 'facility ICP'

  if (siteHit && !treatAsIcp) {
    patch = {
      topic: patch?.topic || null,
      account_id: patch?.account_id || siteHit.account_id,
      site_id: patch?.site_id || siteHit.site_id,
      icp_id: patch?.icp_id || null,
      signal: patch?.signal || null,
    }
  }

  if (!patch?.topic) {
    if (oldTopic === 'fitment' || oldTopic === 'Fitment') patch = { ...patch, topic: 'Fitment' }
    else if (oldTopic === 'facility_report' || oldTopic === 'facility report') {
      patch = { ...patch, topic: 'facility report' }
    } else if (oldTopic === 'signal' || oldTopic === 'Account signals' || oldTopic === 'Facility Signals') {
      patch = {
        ...patch,
        topic: (patch?.site_id || oldTopic === 'Facility Signals') ? 'Facility Signals' : 'Account signals',
      }
    } else if (oldTopic === 'icp' || oldTopic === 'facility ICP') {
      const icpHit = matchIcp(text, ctx.icps)
      patch = {
        ...patch,
        topic: oldTopic === 'facility ICP' ? 'facility ICP' : 'icp',
        icp_id: patch?.icp_id || icpHit?.icp_id || null,
      }
    } else if (oldTopic === 'messaging' || oldTopic === 'messaging signals') {
      patch = { ...patch, topic: 'messaging signals' }
    } else if (oldTopic === 'messaging strategy') {
      patch = { ...patch, topic: 'messaging strategy' }
    }
  }

  if ((patch?.topic === 'Account signals' || patch?.topic === 'messaging signals' || patch?.topic === 'messaging strategy') && !patch.account_id && companyHit) {
    patch.account_id = companyHit.account_id
  }

  if (patch?.topic === 'Account signals' && !patch.signal) {
    const named = ctx.accountSignals.get(patch.account_id) || []
    const allNames = named.length ? named : [...ctx.accountSignals.values()].flat()
    patch.signal = matchSignalName(text, allNames) || matchSignalName(parsed.topicRef, allNames)
  }
  if (patch?.topic === 'Facility Signals' && !patch.signal && patch.site_id) {
    const names = ctx.siteSignals.get(patch.site_id) || []
    patch.signal = matchSignalName(text, names) || matchSignalName(parsed.topicRef, names)
  }

  if (patch?.topic === 'icp') {
    patch.site_id = null
    if (!patch.icp_id) {
      const icpHit = matchIcp(text, ctx.icps)
      patch.icp_id = icpHit?.icp_id || null
    }
  }

  const next = mergePatch(row, patch)
  if (!next) {
    skipped += 1
    console.log('skip', row.session_id.slice(0, 8), row.topic)
    continue
  }

  const { error } = await sb.from('automatisor_chatbot').update(next).eq('session_id', row.session_id)
  if (error) {
    failed += 1
    console.log('fail', row.session_id.slice(0, 8), error.message, next)
    continue
  }
  updated += 1
  Object.assign(byId.get(row.session_id), next)
  console.log('ok', row.session_id.slice(0, 8), row.topic, '→', next)
}

const groups = new Map()
for (const row of byId.values()) {
  if (!identityComplete(row)) continue
  const key = singletonKey(row)
  if (!key) continue
  if (!groups.has(key)) groups.set(key, [])
  groups.get(key).push(row)
}

let promoted = 0
for (const group of groups.values()) {
  if (group.length < 2) continue
  const richest = [...group].sort((a, b) => {
    const delta = messageCount(b.messages) - messageCount(a.messages)
    if (delta) return delta
    return String(b.updated_at).localeCompare(String(a.updated_at))
  })[0]
  const newest = [...group].sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))[0]
  if (richest.session_id === newest.session_id) continue
  const { error } = await sb
    .from('automatisor_chatbot')
    .update({ updated_at: new Date().toISOString() })
    .eq('session_id', richest.session_id)
  if (error) {
    console.log('promote-fail', richest.session_id.slice(0, 8), error.message)
    continue
  }
  promoted += 1
  console.log(
    'promote',
    richest.session_id.slice(0, 8),
    richest.topic,
    'msgs',
    messageCount(richest.messages),
    'over',
    newest.session_id.slice(0, 8),
  )
}

console.log(`\nupdated ${updated} · skipped ${skipped} · failed ${failed} · promoted ${promoted}`)

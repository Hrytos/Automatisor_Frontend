import { supabase } from '../lib/supabaseClient.js'
import { getTeamId } from '../lib/teamId.js'
import { filterPeopleForPlan, getTeamPlanContext } from '../plans/index.js'

const ICP_TABLE = 'ABM_poc_icp'

const VALID_FITMENT = new Set(['High', 'Medium', 'Low'])

function asIdList(raw) {
  if (!Array.isArray(raw)) return []
  return raw.map((id) => String(id)).filter(Boolean)
}

/** Platform account_id on an ICP match (legacy key: abm_account_id). */
export function icpMatchAccountId(match) {
  return String(match?.account_id || match?.abm_account_id || '').trim()
}

/** Platform site_id on an ICP match (legacy key: facility_key). */
export function icpMatchSiteId(match) {
  return String(match?.site_id || match?.facility_key || '').trim()
}

export function normalizeIcpMatch(match) {
  if (!match || typeof match !== 'object' || Array.isArray(match)) return match
  const next = {
    ...match,
    account_id: icpMatchAccountId(match),
    site_id: icpMatchSiteId(match),
  }
  delete next.abm_account_id
  delete next.facility_key
  return next
}

export function normalizeIcpMatches(matches) {
  return (Array.isArray(matches) ? matches : []).map(normalizeIcpMatch)
}

export function toStoredIcpMatch(match) {
  const n = normalizeIcpMatch(match)
  const row = {
    account_id: n.account_id,
    account_name: n.account_name || n.account?.name || '',
    account_logo: n.account_logo || n.account?.logo || null,
    site_id: n.site_id,
    facility_address: n.facility_address || n.facility || '',
    fitment: normalizeFitment(n.fitment),
    people_active: Number(n.people_active ?? n.peopleActive) || 0,
    people_total: Number(n.people_total ?? n.peopleTotal) || 0,
    account_facilities_total: Number(n.account_facilities_total) || 0,
  }
  const reason = String(n.reason || '').trim()
  if (reason) row.reason = reason
  if (typeof n.score === 'number') row.score = n.score
  return row
}

function siteIdsFromMatches(matches) {
  const ids = []
  const seen = new Set()
  for (const m of matches || []) {
    const id = icpMatchSiteId(m)
    if (!id || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

function siteIdsFromMetadata(metadata) {
  return asIdList(metadata?.site_ids)
}

/** Keep other metadata keys; always refresh site_ids from the match list. */
export function icpMetadataWithSiteIds(matches, existing = {}) {
  const base = existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {}
  return { ...base, site_ids: siteIdsFromMatches(matches) }
}

function normalizeFitment(value) {
  return VALID_FITMENT.has(value) ? value : 'Medium'
}

/**
 * Map a stored ICP row into the Discover table shape.
 */
export function toDiscoverRow(row) {
  const matches = normalizeIcpMatches(row.matches)
  const accountIds = new Set(matches.map((m) => m.account_id).filter(Boolean))
  const facilitiesActive = matches.length
  const facilitiesTotal = matches.reduce(
    (sum, m) => sum + (Number(m.account_facilities_total) || 0),
    0,
  )
  // facilitiesTotal above double-counts when multiple matches share an account —
  // compute unique-account facility totals instead when present.
  const facilitiesTotalByAccount = new Map()
  for (const m of matches) {
    if (!m.account_id) continue
    if (!facilitiesTotalByAccount.has(m.account_id)) {
      facilitiesTotalByAccount.set(
        m.account_id,
        Number(m.account_facilities_total) || 0,
      )
    }
  }
  const uniqueFacilitiesTotal = [...facilitiesTotalByAccount.values()].reduce((a, b) => a + b, 0)

  const peopleActiveByAccount = new Map()
  const peopleTotalByAccount = new Map()
  for (const m of matches) {
    if (!m.account_id) continue
    if (!peopleActiveByAccount.has(m.account_id)) {
      peopleActiveByAccount.set(m.account_id, Number(m.people_active) || 0)
    }
    if (!peopleTotalByAccount.has(m.account_id)) {
      peopleTotalByAccount.set(m.account_id, Number(m.people_total) || 0)
    }
  }
  const peopleActive = [...peopleActiveByAccount.values()].reduce((a, b) => a + b, 0)
  const peopleTotal = [...peopleTotalByAccount.values()].reduce((a, b) => a + b, 0)
  const metadata = row.metadata && typeof row.metadata === 'object' ? row.metadata : {}
  const siteIds = siteIdsFromMetadata(metadata)

  return {
    key: row.icp_id,
    icpId: row.icp_id,
    segment: row.segment_name,
    criteria: row.criteria || '',
    fitment: normalizeFitment(row.fitment),
    accounts: accountIds.size,
    facilitiesActive,
    facilitiesTotal: uniqueFacilitiesTotal || facilitiesTotal || facilitiesActive,
    peopleActive,
    peopleTotal,
    matches,
    metadata,
    siteIds: siteIds.length ? siteIds : siteIdsFromMatches(matches),
    createdAt: row.created_at,
  }
}

export async function listIcpSegments(teamId) {
  const tid = teamId || (await getTeamId())
  const { data, error } = await supabase
    .from(ICP_TABLE)
    .select('icp_id, created_at, team_id, segment_name, criteria, fitment, matches, metadata')
    .eq('team_id', tid)
    .order('created_at', { ascending: false })
  if (error) throw error

  const rows = data || []
  const emptyIds = rows
    .filter((row) => !normalizeIcpMatches(row.matches).length)
    .map((row) => row.icp_id)
    .filter(Boolean)
  if (emptyIds.length) {
    await Promise.all(emptyIds.map((id) => deleteIcpSegment(id, tid)))
  }
  const kept = emptyIds.length
    ? rows.filter((row) => !emptyIds.includes(row.icp_id))
    : rows
  return kept.map(toDiscoverRow)
}

/** Fresh read of one segment (null when it no longer exists). Used right before match writes. */
export async function getIcpSegmentOrNull(icpId) {
  const { data, error } = await supabase
    .from(ICP_TABLE)
    .select('icp_id, created_at, team_id, segment_name, criteria, fitment, matches, metadata')
    .eq('icp_id', icpId)
    .maybeSingle()
  if (error) throw error
  return data ? toDiscoverRow(data) : null
}

/**
 * Live portfolio site count per account (team links). Replaces the stale
 * `account_facilities_total` snapshot stored on each ICP match.
 */
export async function countTeamSitesByAccount(teamId) {
  const tid = teamId || (await getTeamId())
  const counts = new Map()
  const pageSize = 1000
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase
      .from('automatisor_team_site')
      .select('account_id')
      .eq('team_id', tid)
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1)
    if (error) throw error
    for (const row of data || []) {
      const id = String(row.account_id || '')
      if (id) counts.set(id, (counts.get(id) || 0) + 1)
    }
    if (!data || data.length < pageSize) break
  }
  return counts
}

/** Replace `facilitiesTotal` with live portfolio counts for the accounts in each segment. */
export function withLiveFacilitiesTotals(segments, siteCountByAccount) {
  if (!siteCountByAccount) return segments
  return (segments || []).map((seg) => {
    const accountIds = new Set((seg.matches || []).map((m) => m.account_id).filter(Boolean))
    let total = 0
    for (const id of accountIds) total += siteCountByAccount.get(String(id)) || 0
    return { ...seg, facilitiesTotal: Math.max(total, seg.facilitiesActive || 0) }
  })
}

export async function getIcpSegment(icpId) {
  const { data, error } = await supabase
    .from(ICP_TABLE)
    .select('icp_id, created_at, team_id, segment_name, criteria, fitment, matches, metadata')
    .eq('icp_id', icpId)
    .single()
  if (error) throw error
  return toDiscoverRow(data)
}

/**
 * Accounts + facilities + people for ICP matching (team portfolio).
 */
export async function listAccountsForIcpMatching() {
  const { listTeamAccounts, listTeamFacilities, listTeamPeople } = await import('./portfolio.js')
  const [accounts, facilities, people, plan] = await Promise.all([
    listTeamAccounts(),
    listTeamFacilities(),
    listTeamPeople(),
    getTeamPlanContext(),
  ])
  const filteredPeople = filterPeopleForPlan(people, plan)

  return accounts.map((row) => {
    const accountFacilities = facilities
      .filter((f) => f.accountId === row.id)
      .map((f) => ({
        key: f.siteId || f.facilityKey,
        address: f.address,
        inCohort: false,
      }))
    const accountPeople = filteredPeople
      .filter((p) => p.accountId === row.id)
      .map((p) => ({
        key: p.contactId || p.personKey,
        name: p.name,
        isTarget: p.isTarget,
      }))
    return {
      id: row.id,
      name: row.name,
      domain: row.domain,
      logo: row.logo,
      facilities: accountFacilities,
      people: accountPeople,
      peopleTotal: accountPeople.length,
      peopleActive: accountPeople.filter((p) => p.isTarget).length,
      icpIds: asIdList(row.icpIds),
    }
  })
}

export async function deleteIcpSegment(icpId, teamId) {
  const id = String(icpId || '').trim()
  if (!id) return
  const tid = teamId || (await getTeamId())
  const { error } = await supabase.from(ICP_TABLE).delete().eq('icp_id', id).eq('team_id', tid)
  if (error) throw error
}

export async function createIcpSegment({
  segmentName,
  criteria,
  fitment,
  matches,
  teamId,
  source,
}) {
  const name = String(segmentName || '').trim()
  if (!name) throw new Error('Segment name is required')

  const storedMatches = normalizeIcpMatches(matches).map(toStoredIcpMatch)
  if (!storedMatches.length) {
    throw new Error('At least one facility match is required to save an ideal facility profile')
  }

  const tid = teamId || (await getTeamId())
  const onboardingDefault = source === 'onboarding'
  if (!onboardingDefault) {
    const { assertCanCreateIdealFacilityProfile } = await import('../plans/idealFacilityProfiles.js')
    await assertCanCreateIdealFacilityProfile({ teamId: tid })
  }
  const payload = {
    team_id: tid,
    segment_name: name,
    criteria: String(criteria || '').trim(),
    fitment: normalizeFitment(fitment),
    matches: storedMatches,
    metadata: icpMetadataWithSiteIds(storedMatches, onboardingDefault ? { source: 'onboarding' } : {}),
  }

  const { data, error } = await supabase.from(ICP_TABLE).insert(payload).select('*').single()
  if (error) throw error
  return toDiscoverRow(data)
}

/** Replace matches (+ optional rollup fitment) on an existing segment. */
export async function updateIcpSegmentMatches(icpId, { matches, fitment, metadata } = {}) {
  const nextMatches = normalizeIcpMatches(matches).map(toStoredIcpMatch)
  if (!nextMatches.length) {
    await deleteIcpSegment(icpId)
    return null
  }
  const { data: current, error: readErr } = await supabase
    .from(ICP_TABLE)
    .select('metadata')
    .eq('icp_id', icpId)
    .maybeSingle()
  if (readErr) throw readErr
  const priorMeta = current?.metadata && typeof current.metadata === 'object' ? current.metadata : {}
  const incoming = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {}
  const patch = {
    matches: nextMatches,
    metadata: icpMetadataWithSiteIds(nextMatches, { ...priorMeta, ...incoming }),
  }
  if (fitment != null) patch.fitment = normalizeFitment(fitment)

  const { data, error } = await supabase
    .from(ICP_TABLE)
    .update(patch)
    .eq('icp_id', icpId)
    .select('*')
    .single()
  if (error) throw error
  return toDiscoverRow(data)
}

const FITMENT_SCORE_FALLBACK = { High: 0.9, Medium: 0.55, Low: 0.15 }

/**
 * Numeric ICP score for one segment/site match (0–1).
 * New ranking matches carry score; legacy fitment-only matches use band midpoints.
 */
export function icpMatchScore(match) {
  const raw = match?.score
  const score = typeof raw === 'string' && raw.trim() ? Number(raw) : raw
  if (typeof score === 'number' && Number.isFinite(score) && score >= 0 && score <= 1) {
    return score
  }
  return FITMENT_SCORE_FALLBACK[normalizeFitment(match?.fitment)] ?? null
}

function averagePercent(scores) {
  if (!scores.length) return null
  return Math.round((scores.reduce((sum, score) => sum + score, 0) / scores.length) * 100)
}

function bestFitment(fitments) {
  if (fitments.includes('High')) return 'High'
  if (fitments.includes('Medium')) return 'Medium'
  if (fitments.includes('Low')) return 'Low'
  return null
}

/**
 * Best facility-level ICP fitment for one account inside a segment.
 */
function matchAccountId(m, accountId) {
  return icpMatchAccountId(m) === String(accountId || '')
}

export function accountFitmentInSegment(segment, accountId) {
  const accountMatches = (segment.matches || []).filter((m) => matchAccountId(m, accountId))
  return bestFitment(accountMatches.map((m) => m.fitment)) || null
}

/** site_id set from metadata.site_ids, with matches as fallback. */
export function segmentMatchedSiteIds(segment) {
  if (!segment) return new Set()
  const fromMeta = asIdList(segment.siteIds).length
    ? asIdList(segment.siteIds)
    : siteIdsFromMetadata(segment.metadata)
  if (fromMeta.length) return new Set(fromMeta)
  return new Set(siteIdsFromMatches(segment.matches))
}

/** Account ids referenced in one or more named segments. */
export function accountIdsForSegmentNames(segments, segmentNames) {
  const names = new Set(Array.isArray(segmentNames) ? segmentNames : [segmentNames].filter(Boolean))
  const ids = new Set()
  for (const seg of segments || []) {
    if (!names.has(seg.segment)) continue
    for (const m of seg.matches || []) {
      const id = icpMatchAccountId(m)
      if (id) ids.add(id)
    }
  }
  return ids
}

/**
 * Percent for Accounts ICP-Fit column.
 * Each matched site gets one vote: first average its scores across segments,
 * then average those site-level scores for the account.
 */
function relevantSegmentsForAccount(accountId, segments, icpIds = []) {
  const linkedIds = asIdList(icpIds)
  return (segments || []).filter((seg) => {
    if (linkedIds.length) return linkedIds.includes(seg.icpId)
    return (seg.matches || []).some((m) => matchAccountId(m, accountId))
  })
}

function siteExcludedFromPlan(siteId, excludeSiteIds) {
  if (!excludeSiteIds || !siteId) return false
  return excludeSiteIds.has(String(siteId))
}

export function computeAccountIcpFitPercent(accountId, segments, icpIds = [], excludeSiteIds = null) {
  const relevant = relevantSegmentsForAccount(accountId, segments, icpIds)
  if (!relevant.length) return null

  const scoresBySite = new Map()
  for (const seg of relevant) {
    for (const match of seg.matches || []) {
      if (!matchAccountId(match, accountId)) continue
      const siteId = icpMatchSiteId(match)
      const score = icpMatchScore(match)
      if (!siteId || score == null || siteExcludedFromPlan(siteId, excludeSiteIds)) continue
      if (!scoresBySite.has(siteId)) scoresBySite.set(siteId, [])
      scoresBySite.get(siteId).push(score)
    }
  }
  const siteScores = [...scoresBySite.values()]
    .map((scores) => scores.reduce((sum, score) => sum + score, 0) / scores.length)
  return averagePercent(siteScores)
}

/** High / Medium / Low counts for (segment × site) matches on one account. */
export function computeAccountIcpFitCounts(accountId, segments, icpIds = [], excludeSiteIds = null) {
  const relevant = relevantSegmentsForAccount(accountId, segments, icpIds)
  const matches = relevant.flatMap((seg) =>
    (seg.matches || []).filter((match) => {
      if (!matchAccountId(match, accountId)) return false
      return !siteExcludedFromPlan(icpMatchSiteId(match), excludeSiteIds)
    }),
  )
  return icpFitmentCounts(matches)
}

/**
 * Percent for Facilities ICP-Fit column — one site only.
 * Averages segment scores where this site_id appears in matches.
 * Returns null when the site is not in any ICP segment.
 */
export function computeSiteIcpFitPercent(accountId, siteId, segments) {
  const sid = normalizeSiteIdFilter(siteId)
  if (!accountId || !sid) return null

  const scores = []
  for (const seg of segments || []) {
    const match = (seg.matches || []).find(
      (m) => matchAccountId(m, accountId) && icpMatchSiteId(m) === sid,
    )
    if (!match) continue
    const score = icpMatchScore(match)
    if (score != null) scores.push(score)
  }
  return averagePercent(scores)
}

/** High / Medium / Low counts for one site across ICP segments. */
export function computeSiteIcpFitCounts(accountId, siteId, segments) {
  const sid = normalizeSiteIdFilter(siteId)
  if (!accountId || !sid) return { High: 0, Medium: 0, Low: 0 }

  const matches = []
  for (const seg of segments || []) {
    const match = (seg.matches || []).find(
      (m) => matchAccountId(m, accountId) && icpMatchSiteId(m) === sid,
    )
    if (match) matches.push(match)
  }
  return icpFitmentCounts(matches)
}

/** Facilities table row.key is `${accountId}:${siteId}` — normalize to site UUID. */
export function normalizeSiteIdFilter(siteId) {
  const raw = String(siteId || '').trim()
  if (!raw) return ''
  const colon = raw.indexOf(':')
  return colon >= 0 ? raw.slice(colon + 1).trim() : raw
}

/**
 * One table row per (segment, site) match for an account.
 * Optional siteId limits rows to a single facility (Facilities ICP Fit drawer).
 */
export async function listIcpSiteRowsForAccount(accountId, siteId = '', teamId) {
  const segments = await listIcpSegmentsForAccount(accountId, teamId)
  const siteFilter = normalizeSiteIdFilter(siteId)
  const rows = []

  for (const seg of segments) {
    for (const match of seg.matches || []) {
      const sid = icpMatchSiteId(match)
      if (!sid) continue
      if (siteFilter && sid !== siteFilter) continue

      rows.push({
        key: `${seg.icpId}:${sid}`,
        icpId: seg.icpId,
        siteId: sid,
        segment: seg.segment,
        criteria: seg.criteria,
        fitment: normalizeFitment(match.fitment),
        facility:
          match.facility_address ||
          match.facility ||
          match.facility_name ||
          sid,
        matches: [match],
      })
    }
  }

  return rows
}

/**
 * Segments that mention this account in matches (platform account_id).
 */
export async function listIcpSegmentsForAccount(accountId, teamId) {
  const segments = await listIcpSegments(teamId)
  return segments
    .filter((seg) => (seg.matches || []).some((m) => matchAccountId(m, accountId)))
    .map((seg) => {
      const accountMatches = (seg.matches || []).filter((m) => matchAccountId(m, accountId))
      const fitment =
        accountFitmentInSegment(seg, accountId) || normalizeFitment(seg.fitment)
      return {
        key: seg.icpId,
        icpId: seg.icpId,
        segment: seg.segment,
        criteria: seg.criteria,
        fitment,
        facilities: accountMatches.length,
        matches: accountMatches,
      }
    })
}

export function icpFitmentCounts(matches) {
  const counts = { High: 0, Medium: 0, Low: 0 }
  for (const match of normalizeIcpMatches(matches)) {
    const fitment = normalizeFitment(match.fitment)
    if (counts[fitment] != null) counts[fitment] += 1
  }
  return counts
}

export function filterIcpMatchesByFitment(matches, fitments) {
  const allowed = new Set((fitments || []).filter((value) => VALID_FITMENT.has(value)))
  if (!allowed.size) return []
  return normalizeIcpMatches(matches).filter((match) => allowed.has(normalizeFitment(match.fitment)))
}

export function accountIdsFromIcpMatches(matches) {
  return [...new Set(normalizeIcpMatches(matches).map((match) => match.account_id).filter(Boolean))]
}

/** Group IFP matches by platform account_id (stable Map iteration order = first-seen). */
export function groupIcpMatchesByAccount(matches) {
  const map = new Map()
  for (const match of normalizeIcpMatches(matches)) {
    const id = match.account_id
    if (!id) continue
    if (!map.has(id)) map.set(id, [])
    map.get(id).push(match)
  }
  return map
}

export function accountDisplayNameFromIcpMatches(matches, accountId) {
  const id = String(accountId || '').trim()
  const row = normalizeIcpMatches(matches).find((m) => m.account_id === id)
  const name = row?.account_name || row?.account?.name || ''
  const trimmed = String(name).trim()
  return trimmed || 'Account'
}

export function icpMatchesToProjectSites(matches) {
  return normalizeIcpMatches(matches)
    .map((match) => ({
      accountId: match.account_id,
      siteId: match.site_id,
    }))
    .filter((row) => row.accountId && row.siteId)
}

const ICP_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Valid platform ICP segment id (uuid). */
export function normalizeIcpSegmentId(value) {
  const trimmed = String(value || '').trim()
  return ICP_UUID_RE.test(trimmed) ? trimmed : null
}

/** Resolve icp_id from a Discover segment row or API payload. */
export function segmentIcpId(segment) {
  if (!segment) return null
  return normalizeIcpSegmentId(segment.icpId ?? segment.icp_id ?? segment.key)
}

export { asIdList, normalizeFitment, VALID_FITMENT, FITMENT_SCORE_FALLBACK }

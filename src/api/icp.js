import { supabase } from '../lib/supabaseClient.js'
import { getCustomerId } from '../lib/customerId.js'
import { getTeamId } from '../lib/teamId.js'
import { unwrapFacilities } from './facilities.js'
import { logoUrlForDomain } from '../utils/logo.js'

const ICP_TABLE = 'ABM_poc_icp'
const ACCOUNT_TABLE = 'ABM_poc'

const VALID_FITMENT = new Set(['High', 'Medium', 'Low'])

function asIdList(raw) {
  if (!Array.isArray(raw)) return []
  return raw.map((id) => String(id)).filter(Boolean)
}

function normalizeFitment(value) {
  return VALID_FITMENT.has(value) ? value : 'Medium'
}

function resolveLogo(logo, domain) {
  if (logo && !String(logo).includes('logo.clearbit.com/')) return logo
  return logoUrlForDomain(domain) || logo || null
}

function unwrapPeople(raw) {
  if (Array.isArray(raw)) return raw
  if (raw && typeof raw === 'object' && Array.isArray(raw.people)) return raw.people
  return []
}

/**
 * Map a stored ICP row into the Discover table shape.
 */
export function toDiscoverRow(row) {
  const matches = Array.isArray(row.matches) ? row.matches : []
  const accountIds = new Set(matches.map((m) => m.abm_account_id).filter(Boolean))
  const facilitiesActive = matches.length
  const facilitiesTotal = matches.reduce(
    (sum, m) => sum + (Number(m.account_facilities_total) || 0),
    0,
  )
  // facilitiesTotal above double-counts when multiple matches share an account —
  // compute unique-account facility totals instead when present.
  const facilitiesTotalByAccount = new Map()
  for (const m of matches) {
    if (!m.abm_account_id) continue
    if (!facilitiesTotalByAccount.has(m.abm_account_id)) {
      facilitiesTotalByAccount.set(
        m.abm_account_id,
        Number(m.account_facilities_total) || 0,
      )
    }
  }
  const uniqueFacilitiesTotal = [...facilitiesTotalByAccount.values()].reduce((a, b) => a + b, 0)

  const peopleActive = matches.reduce((sum, m) => sum + (Number(m.people_active) || 0), 0)
  const peopleTotalByAccount = new Map()
  for (const m of matches) {
    if (!m.abm_account_id) continue
    if (!peopleTotalByAccount.has(m.abm_account_id)) {
      peopleTotalByAccount.set(m.abm_account_id, Number(m.people_total) || 0)
    }
  }
  const peopleTotal = [...peopleTotalByAccount.values()].reduce((a, b) => a + b, 0)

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
    peopleTotal: peopleTotal || peopleActive,
    matches,
    createdAt: row.created_at,
  }
}

export async function listIcpSegments(teamId) {
  const tid = teamId || (await getTeamId())
  const { data, error } = await supabase
    .from(ICP_TABLE)
    .select('icp_id, created_at, team_id, segment_name, criteria, fitment, matches')
    .eq('team_id', tid)
    .order('created_at', { ascending: false })
  if (error) throw error
  return (data || []).map(toDiscoverRow)
}

export async function getIcpSegment(icpId) {
  const { data, error } = await supabase
    .from(ICP_TABLE)
    .select('icp_id, created_at, team_id, segment_name, criteria, fitment, matches')
    .eq('icp_id', icpId)
    .single()
  if (error) throw error
  return toDiscoverRow(data)
}

/**
 * Accounts + facilities + people for ICP matching under this customer.
 */
export async function listAccountsForIcpMatching(customerId = getCustomerId()) {
  const { data, error } = await supabase
    .from(ACCOUNT_TABLE)
    .select('id, account_name, account_domain, account_logo, facilities, people, icp_ids')
    .eq('customer_id', customerId)
    .order('created_at', { ascending: true })
  if (error) throw error

  return (data || []).map((row) => {
    const facilities = unwrapFacilities(row.facilities).list
    const people = unwrapPeople(row.people)
    return {
      id: row.id,
      name: row.account_name,
      domain: row.account_domain,
      logo: resolveLogo(row.account_logo, row.account_domain),
      facilities,
      people,
      peopleTotal: people.length,
      peopleActive: people.filter((p) => p.isTarget).length || people.length,
      icpIds: asIdList(row.icp_ids),
    }
  })
}

export async function createIcpSegment({
  segmentName,
  criteria,
  fitment,
  matches,
  teamId,
}) {
  const name = String(segmentName || '').trim()
  if (!name) throw new Error('Segment name is required')

  const tid = teamId || (await getTeamId())
  const payload = {
    team_id: tid,
    segment_name: name,
    criteria: String(criteria || '').trim(),
    fitment: normalizeFitment(fitment),
    matches: Array.isArray(matches) ? matches : [],
  }

  const { data, error } = await supabase.from(ICP_TABLE).insert(payload).select('*').single()
  if (error) throw error
  return toDiscoverRow(data)
}

/**
 * Append icpId to each account's icp_ids JSON array (no duplicates).
 */
export async function appendIcpIdToAccounts(accountIds, icpId) {
  const ids = [...new Set((accountIds || []).map(String).filter(Boolean))]
  const icp = String(icpId || '')
  if (!ids.length || !icp) return

  await Promise.all(
    ids.map(async (accountId) => {
      const { data, error } = await supabase
        .from(ACCOUNT_TABLE)
        .select('icp_ids')
        .eq('id', accountId)
        .single()
      if (error) throw error

      const current = asIdList(data?.icp_ids)
      if (current.includes(icp)) return

      const { error: updateError } = await supabase
        .from(ACCOUNT_TABLE)
        .update({ icp_ids: [...current, icp] })
        .eq('id', accountId)
      if (updateError) throw updateError
    }),
  )
}

const FITMENT_SCORE = { High: 90, Medium: 55, Low: 25 }

function bestFitment(fitments) {
  if (fitments.includes('High')) return 'High'
  if (fitments.includes('Medium')) return 'Medium'
  if (fitments.includes('Low')) return 'Low'
  return null
}

/**
 * Best facility-level ICP fitment for one account inside a segment.
 */
export function accountFitmentInSegment(segment, accountId) {
  const accountMatches = (segment.matches || []).filter((m) => m.abm_account_id === accountId)
  return bestFitment(accountMatches.map((m) => m.fitment)) || null
}

/**
 * Percent for Accounts ICP-Fit column from linked segments.
 * Averages High=90 / Medium=55 / Low=25 across segments the account is in.
 * Returns null when the account has no ICP linkage.
 */
export function computeAccountIcpFitPercent(accountId, segments, icpIds = []) {
  const linkedIds = asIdList(icpIds)
  const relevant = (segments || []).filter((seg) => {
    if (linkedIds.length) return linkedIds.includes(seg.icpId)
    return (seg.matches || []).some((m) => m.abm_account_id === accountId)
  })
  if (!relevant.length) return null

  const scores = []
  for (const seg of relevant) {
    const fitment = accountFitmentInSegment(seg, accountId) || normalizeFitment(seg.fitment)
    const score = FITMENT_SCORE[fitment]
    if (typeof score === 'number') scores.push(score)
  }
  if (!scores.length) return null
  return Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)
}

/**
 * Segments linked on an account via ABM_poc.icp_ids, with that account's matches.
 */
export async function listIcpSegmentsForAccount(accountId, teamId) {
  const { data: account, error } = await supabase
    .from(ACCOUNT_TABLE)
    .select('icp_ids')
    .eq('id', accountId)
    .single()
  if (error) throw error

  const icpIds = asIdList(account?.icp_ids)
  if (!icpIds.length) return []

  const segments = await listIcpSegments(teamId)
  return segments
    .filter((seg) => icpIds.includes(seg.icpId))
    .map((seg) => {
      const accountMatches = (seg.matches || []).filter((m) => m.abm_account_id === accountId)
      const fitment =
        accountFitmentInSegment(seg, accountId) || normalizeFitment(seg.fitment)
      return {
        key: seg.icpId,
        icpId: seg.icpId,
        segment: seg.segment,
        fitment,
        facilities: accountMatches.length,
      }
    })
}

export { asIdList, normalizeFitment, VALID_FITMENT, FITMENT_SCORE }

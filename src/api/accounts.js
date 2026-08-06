import { supabase } from '../lib/supabaseClient.js'
import { unwrapFacilities } from './facilities.js'
import { addressesMatch } from '../utils/addresses.js'
import { getCustomerId } from '../lib/customerId.js'
import { logoUrlForDomain, resolveAccountLogo } from '../utils/logo.js'
import {
  getAccountLevelSignalsFromRows,
  getFacilityLevelInsightsFromResearch,
  getFacilityLevelSignalRowsFromResearch,
} from './customerSitesResearch.js'

const TABLE = 'ABM_poc'

const AVATAR_COLORS = ['#fa8c16', '#4C6FFF', '#13c2c2', '#eb2f96', '#722ed1', '#52c41a']

/** Normalize JSONB that may be a flat array or a wrapped `{ company, <key>: [...] }` object. */
function asList(raw, nestedKey) {
  if (Array.isArray(raw)) return raw
  if (raw && typeof raw === 'object' && Array.isArray(raw[nestedKey])) return raw[nestedKey]
  return []
}

/**
 * Some seeded signal values arrive as several titles joined by a bare comma
 * ("Sortation scale-up,Network expansion"). Split those apart, but leave real
 * titles that contain commas intact ("Labor pressure, shift structure, and ...")
 * by only splitting on a comma that is not followed by whitespace.
 */
function uniqueTitles(titles) {
  const seen = new Set()
  const out = []
  for (const title of titles) {
    for (const part of String(title || '').split(/,(?!\s)/)) {
      const text = part.trim()
      if (!text || seen.has(text)) continue
      seen.add(text)
      out.push(text)
    }
  }
  return out
}

function summarizeHeatmap(heatmap) {
  if (!heatmap) return null
  const data = typeof heatmap === 'string' ? JSON.parse(heatmap) : heatmap
  let high = 0
  let medium = 0
  let low = 0
  let goalMet = 0
  let targeted = 0
  for (const section of data.sections || []) {
    for (const row of section.rows || []) {
      targeted += Number(row.peopleTargeted) || 0
      if (typeof row.goalMet === 'number') goalMet += row.goalMet
      for (const step of row.steps || []) {
        high += step.high || 0
        medium += step.medium || 0
        low += step.low || 0
      }
    }
  }
  if (!high && !medium && !low && !targeted) return null
  return {
    progress: targeted ? Math.min(100, Math.round((goalMet / targeted) * 100)) : 0,
    engagementLevels: { high, medium, low },
  }
}

/**
 * Build accounts-table column payloads.
 * Signal/insight titles come from automatisor_customer_sites research rows.
 */
export function buildAccountColumns(row, researchRows = []) {
  const facilities = unwrapFacilities(row.facilities).list
  const accountSignals = getAccountLevelSignalsFromRows(researchRows)
  const facilityInsights = getFacilityLevelInsightsFromResearch(researchRows)
  const facilitySignals = getFacilityLevelSignalRowsFromResearch(researchRows)
  const people = asList(row.people, 'people')

  const cohortFacilities = facilities.filter((f) => f.inCohort)
  const selected = cohortFacilities.length
  const facilitiesLabel =
    facilities.length === 0
      ? null
      : selected > 0
        ? `${selected} of ${facilities.length} selected`
        : `${facilities.length} discovered`

  const inCohort = (facilityAddress) =>
    cohortFacilities.some((facility) => addressesMatch(facility.address, facilityAddress))

  // Prefer site-scoped facility signals for the table; fall back to insights (`field`)
  const cohortFacilityTitles = uniqueTitles(
    facilitySignals.some((s) => s.facility)
      ? facilitySignals.filter((s) => s.facility && inCohort(s.facility)).map((s) => s.signal)
      : facilityInsights
          .filter((insight) => insight.facility && inCohort(insight.facility))
          .map((insight) => insight.field || insight.signal),
  )

  return {
    facilities: facilitiesLabel,
    facilitiesCount: facilities.length,
    accountLevelBuyingSignals: uniqueTitles(accountSignals.map((s) => s.signal)),
    facilityLevelBuyingSignals: cohortFacilityTitles,
    people: people.map((person, i) => ({
      label: (person.name || '?').charAt(0).toUpperCase(),
      background: AVATAR_COLORS[i % AVATAR_COLORS.length],
      color: '#fff',
    })),
    engagement: summarizeHeatmap(row.engagement_heatmap),
    engagement_heatmap: row.engagement_heatmap,
  }
}

function normalizeSequenceSelection(raw) {
  const minRaw = Number(raw?.min)
  const maxRaw = Number(raw?.max)
  let min = Number.isFinite(minRaw) ? Math.round(minRaw) : 3
  let max = Number.isFinite(maxRaw) ? Math.round(maxRaw) : 5
  min = Math.min(10, Math.max(3, min))
  max = Math.min(10, Math.max(3, max))
  if (max < min) max = min
  return { min, max }
}

async function loadResearchByAccountId(customerId) {
  const { data, error } = await supabase
    .from('automatisor_customer_sites')
    .select(
      'abm_account_id, site_address, account_level_signals, facility_level_signals, account_level_insights, facility_level_insights',
    )
    .eq('customer_id', customerId)
    .not('abm_account_id', 'is', null)

  if (error) {
    console.warn('[accounts] customer_sites research load failed', error.message)
    return new Map()
  }

  const byAccount = new Map()
  for (const row of data || []) {
    const key = row.abm_account_id
    if (!byAccount.has(key)) byAccount.set(key, [])
    byAccount.get(key).push(row)
  }
  return byAccount
}

export async function listAccounts() {
  const customerId = getCustomerId()
  const [{ data, error }, researchByAccount] = await Promise.all([
    supabase
      .from(TABLE)
      .select(
        'id, account_name, account_domain, account_logo, active_state, paused, goal, sequence_selection, note, engagement_heatmap, facilities, people, icp_ids',
      )
      .order('created_at', { ascending: true }),
    loadResearchByAccountId(customerId),
  ])
  if (error) throw error

  return data.map((row) => {
    const columns = buildAccountColumns(row, researchByAccount.get(row.id) || [])
    return {
      id: row.id,
      name: row.account_name,
      domain: row.account_domain,
      logo: resolveAccountLogo(row.account_logo, row.account_domain),
      active_state: row.active_state,
      paused: row.paused,
      goal: row.goal,
      sequenceSelection: normalizeSequenceSelection(row.sequence_selection),
      note: row.note,
      engagement_heatmap: row.engagement_heatmap,
      icpIds: Array.isArray(row.icp_ids) ? row.icp_ids.map(String).filter(Boolean) : [],
      ...columns,
    }
  })
}

export async function addAccounts(rows) {
  // rows: [{ name, domain }]
  const customerId = getCustomerId()
  const inserts = rows.map((r) => ({
    customer_id: customerId,
    account_name: r.name,
    account_domain: r.domain || null,
    account_logo: logoUrlForDomain(r.domain),
    active_state: 'New Account',
  }))
  const { data, error } = await supabase.from(TABLE).insert(inserts).select()
  if (error) throw error
  return data
}

export async function setAccountPaused(id, paused) {
  const { error } = await supabase.from(TABLE).update({ paused }).eq('id', id)
  if (error) throw error
}

export async function setAccountGoal(id, goal) {
  const { error } = await supabase.from(TABLE).update({ goal }).eq('id', id)
  if (error) throw error
}

export async function setSequenceSelection(id, sequenceSelection) {
  const { error } = await supabase
    .from(TABLE)
    .update({ sequence_selection: normalizeSequenceSelection(sequenceSelection) })
    .eq('id', id)
  if (error) throw error
}

export async function setActiveState(id, activeState) {
  const { error } = await supabase.from(TABLE).update({ active_state: activeState }).eq('id', id)
  if (error) throw error
}

/** POC: wipe messaging + sequences on app refresh so Create always starts at Goals. */
export async function clearAllMessagingAndSequences() {
  const { error } = await supabase
    .from(TABLE)
    .update({ messaging_content: {}, campaign_sequence: [] })
    .not('id', 'is', null)
  if (error) throw error
}

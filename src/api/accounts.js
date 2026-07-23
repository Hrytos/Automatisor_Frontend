import { supabase } from '../lib/supabaseClient.js'
import { unwrapFacilities } from './facilities.js'
import { addressesMatch } from '../utils/addresses.js'

const TABLE = 'ABM_poc'

const AVATAR_COLORS = ['#fa8c16', '#4C6FFF', '#13c2c2', '#eb2f96', '#722ed1', '#52c41a']

/** Normalize JSONB that may be a flat array or a wrapped `{ company, <key>: [...] }` object. */
function asList(raw, nestedKey) {
  if (Array.isArray(raw)) return raw
  if (raw && typeof raw === 'object' && Array.isArray(raw[nestedKey])) return raw[nestedKey]
  return []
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

/** Build the accounts-table column payloads from the seeded JSONB columns. */
export function buildAccountColumns(row) {
  const facilities = unwrapFacilities(row.facilities).list
  const accountSignals = asList(row.account_level_signals, 'signals')
  const facilitySignals = asList(row.facility_level_signals, 'signals')
  const people = asList(row.people, 'people')

  const cohortFacilities = facilities.filter((f) => f.inCohort)
  const selected = cohortFacilities.length
  const facilitiesLabel =
    facilities.length === 0
      ? null
      : selected > 0
        ? `${selected} of ${facilities.length} selected`
        : `${facilities.length} discovered`

  // Only surface facility-level signals for sites currently in the cohort
  const cohortFacilitySignals = facilitySignals.filter((signal) =>
    cohortFacilities.some((facility) => addressesMatch(facility.address, signal.facility)),
  )

  return {
    facilities: facilitiesLabel,
    facilitiesCount: facilities.length,
    accountLevelBuyingSignals: accountSignals.map((s) => s.signal).filter(Boolean),
    facilityLevelBuyingSignals: cohortFacilitySignals.map((s) => s.signal).filter(Boolean),
    people: people.map((person, i) => ({
      label: (person.name || '?').charAt(0).toUpperCase(),
      background: AVATAR_COLORS[i % AVATAR_COLORS.length],
      color: '#fff',
    })),
    engagement: summarizeHeatmap(row.engagement_heatmap),
    engagement_heatmap: row.engagement_heatmap,
  }
}

export async function listAccounts() {
  const { data, error } = await supabase
    .from(TABLE)
    .select(
      'id, account_name, account_domain, account_logo, active_state, paused, goal, note, engagement_heatmap, facilities, account_level_signals, facility_level_signals, people',
    )
    .order('created_at', { ascending: true })
  if (error) throw error
  return data.map((row) => {
    const columns = buildAccountColumns(row)
    return {
      id: row.id,
      name: row.account_name,
      domain: row.account_domain,
      logo: row.account_logo,
      active_state: row.active_state,
      paused: row.paused,
      goal: row.goal,
      note: row.note,
      engagement_heatmap: row.engagement_heatmap,
      ...columns,
    }
  })
}

export async function addAccounts(rows) {
  // rows: [{ name, domain }]
  const inserts = rows.map((r) => ({
    account_name: r.name,
    account_domain: r.domain || null,
    account_logo: r.domain ? `https://logo.clearbit.com/${r.domain}` : null,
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

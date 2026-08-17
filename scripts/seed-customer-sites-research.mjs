/**
 * Seed team account + site research from ABM_poc (legacy import path).
 *
 * Prerequisites:
 *   supabase/migrate_team_account_site_data.sql
 *   supabase/migrate_team_account_site_research.sql
 *
 * Prefer SQL backfill from automatisor_customer_sites when that table still exists.
 * Use this script only for fresh ABM_poc imports.
 *
 * Usage:
 *   node scripts/seed-customer-sites-research.mjs
 */
import { createClient } from '@supabase/supabase-js'
import { loadEnvLocal, resolveTeamId } from './lib/scriptEnv.mjs'

function unwrapFacilities(raw) {
  if (Array.isArray(raw)) return raw
  if (raw && typeof raw === 'object' && Array.isArray(raw.facilities)) return raw.facilities
  return []
}

function asList(raw, nestedKey) {
  if (Array.isArray(raw)) return raw
  if (raw && typeof raw === 'object' && Array.isArray(raw[nestedKey])) return raw[nestedKey]
  return []
}

function normalizeAddress(address) {
  return String(address || '')
    .toLowerCase()
    .replace(/,?\s*united states$/i, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function addressesMatch(a, b) {
  const na = normalizeAddress(a)
  const nb = normalizeAddress(b)
  if (!na || !nb) return false
  return na === nb || na.startsWith(nb) || nb.startsWith(na)
}

function siteContextForAddress(address, account) {
  const lower = String(address || '').toLowerCase()
  if (lower.includes('indianapolis') || lower.includes('morris')) {
    return account.site_level_context_indianapolis || {}
  }
  if (lower.includes('oconomowoc') || lower.includes('valley rd')) {
    return account.site_level_context_oconomowoc || {}
  }
  return {}
}

function filterByFacility(rows, address) {
  return rows.filter((row) => addressesMatch(row.facility || row.address, address))
}

function normalizeDomain(domain) {
  return String(domain || '')
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0]
    .trim()
}

loadEnvLocal()

const url = process.env.VITE_SUPABASE_URL
const key = process.env.VITE_SUPABASE_ANON_KEY
const customerId = process.env.VITE_ABM_CHAT_CUSTOMER_ID

if (!url || !key || !customerId) {
  console.error('Missing VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY / VITE_ABM_CHAT_CUSTOMER_ID')
  process.exit(1)
}

const sb = createClient(url, key)

let teamId
try {
  teamId = await resolveTeamId(sb)
} catch (err) {
  console.error(err.message)
  process.exit(1)
}

const probe = await sb.from('automatisor_site_research').select('id').limit(1)
if (probe.error) {
  console.error('Run supabase/migrate_team_account_site_research.sql first.')
  console.error(probe.error.message)
  process.exit(1)
}

const { data: accounts, error: accErr } = await sb
  .from('ABM_poc')
  .select(
    'id, account_name, account_domain, customer_id, facilities, account_level_signals, facility_level_signals, account_level_insights, facility_level_insights, account_level_context, site_level_context_oconomowoc, site_level_context_indianapolis',
  )
  .eq('customer_id', customerId)

if (accErr || !accounts?.length) {
  console.warn('ABM_poc is retired or empty. Skip this seed; use SQL backfill instead.')
  if (accErr) console.warn(accErr.message)
  process.exit(0)
}

let accountUpserts = 0
let siteUpserts = 0
let skipped = 0

for (const account of accounts || []) {
  const facilities = unwrapFacilities(account.facilities)
  const accountSignals = asList(account.account_level_signals, 'signals')
  const facilitySignals = asList(account.facility_level_signals, 'signals')
  const accountInsights = asList(account.account_level_insights, 'insights')
  const facilityInsights = asList(account.facility_level_insights, 'insights')
  const accountContext = account.account_level_context || {}

  const domain = normalizeDomain(account.account_domain)
  let platformAccountId = null
  if (domain) {
    const { data: platformAcct } = await sb
      .from('accounts')
      .select('account_id')
      .eq('account_domain', domain)
      .maybeSingle()
    platformAccountId = platformAcct?.account_id || null
  }
  if (!platformAccountId) {
    console.warn(`  skip (no platform account): ${account.account_name}`)
    skipped += facilities.length
    continue
  }

  const accountResearchPayload = {
    account_id: platformAccountId,
    account_level_context: accountContext,
    account_report: {},
    updated_at: new Date().toISOString(),
  }

  const { data: accountResearch, error: acctResearchErr } = await sb
    .from('automatisor_account_research')
    .upsert(accountResearchPayload, { onConflict: 'account_id' })
    .select('id')
    .single()
  if (acctResearchErr) {
    console.error(`Account research upsert failed for ${account.account_name}:`, acctResearchErr.message)
    process.exit(1)
  }

  const accountDataPayload = {
    team_id: teamId,
    account_id: platformAccountId,
    account_research_id: accountResearch.id,
    account_level_signals: accountSignals,
    account_level_insights: accountInsights,
    notes: '',
    updated_at: new Date().toISOString(),
  }

  const { error: acctInsErr } = await sb
    .from('automatisor_team_account_data')
    .upsert(accountDataPayload, { onConflict: 'team_id,account_id' })
  if (acctInsErr) {
    console.error(`Account data upsert failed for ${account.account_name}:`, acctInsErr.message)
    process.exit(1)
  }
  accountUpserts += 1

  for (const facility of facilities) {
    const siteAddress = String(facility.address || '').trim()
    if (!siteAddress) {
      skipped += 1
      continue
    }

    const { data: sites } = await sb
      .from('account_sites')
      .select('site_id, full_address')
      .eq('account_id', platformAccountId)

    const matched = (sites || []).find((s) => addressesMatch(s.full_address, siteAddress))
    if (!matched?.site_id) {
      console.warn(`  skip site (no account_sites match): ${siteAddress}`)
      skipped += 1
      continue
    }

    const siteResearchPayload = {
      site_id: matched.site_id,
      account_id: platformAccountId,
      site_level_context: siteContextForAddress(siteAddress, account),
      site_report: {},
      updated_at: new Date().toISOString(),
    }

    const { data: siteResearch, error: siteResearchErr } = await sb
      .from('automatisor_site_research')
      .upsert(siteResearchPayload, { onConflict: 'site_id' })
      .select('id')
      .single()
    if (siteResearchErr) {
      console.error(`Site research upsert failed for ${siteAddress}:`, siteResearchErr.message)
      process.exit(1)
    }

    const siteDataPayload = {
      team_id: teamId,
      site_id: matched.site_id,
      account_id: platformAccountId,
      site_research_id: siteResearch.id,
      facility_level_signals: filterByFacility(facilitySignals, siteAddress),
      facility_level_insights: filterByFacility(facilityInsights, siteAddress),
      notes: facility.notes || '',
      updated_at: new Date().toISOString(),
    }

    const { error: siteErr } = await sb
      .from('automatisor_team_site_data')
      .upsert(siteDataPayload, { onConflict: 'team_id,site_id' })
    if (siteErr) {
      console.error(`Site data upsert failed for ${siteAddress}:`, siteErr.message)
      process.exit(1)
    }
    siteUpserts += 1
    console.log(`OK  ${account.account_name} → ${siteAddress}`)
  }
}

console.log(
  `\nDone. Account rows ${accountUpserts}, site rows ${siteUpserts}, skipped ${skipped}.`,
)

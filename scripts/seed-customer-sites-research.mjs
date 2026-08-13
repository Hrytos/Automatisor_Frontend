/**
 * Seed automatisor_customer_sites ABM research rows from ABM_poc.
 *
 * Prerequisites: run supabase/migrate_abm_customer_sites_research.sql first.
 *
 * Usage (from repo root):
 *   node scripts/seed-customer-sites-research.mjs
 *
 * Loads VITE_* from .env.local
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

function loadEnvLocal() {
  const path = resolve(process.cwd(), '.env.local')
  const text = readFileSync(path, 'utf8')
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.trim().startsWith('#')) continue
    const m = line.match(/^([^#=]+)=(.*)$/)
    if (!m) continue
    process.env[m[1].trim()] = m[2].trim()
  }
}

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

loadEnvLocal()

const url = process.env.VITE_SUPABASE_URL
const key = process.env.VITE_SUPABASE_ANON_KEY
const customerId = process.env.VITE_ABM_CHAT_CUSTOMER_ID

if (!url || !key || !customerId) {
  console.error('Missing VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY / VITE_ABM_CHAT_CUSTOMER_ID')
  process.exit(1)
}

const sb = createClient(url, key)

const probe = await sb
  .from('automatisor_customer_sites')
  .select('site_address, abm_account_id, account_level_signals, site_level_context')
  .limit(1)

if (probe.error) {
  console.error('Columns missing or table unreadable. Run migrate_abm_customer_sites_research.sql first.')
  console.error(probe.error.message)
  process.exit(1)
}

const { data: accounts, error: accErr } = await sb
  .from('ABM_poc')
  .select(
    'id, account_name, customer_id, facilities, account_level_signals, facility_level_signals, account_level_insights, facility_level_insights, account_level_context, site_level_context_oconomowoc, site_level_context_indianapolis',
  )
  .eq('customer_id', customerId)

if (accErr || !accounts?.length) {
  console.warn('ABM_poc is retired. Skip this seed; research already lives on automatisor_customer_sites.')
  if (accErr) console.warn(accErr.message)
  process.exit(0)
}

let upserted = 0
let skipped = 0

for (const account of accounts || []) {
  const facilities = unwrapFacilities(account.facilities)
  const accountSignals = asList(account.account_level_signals, 'signals')
  const facilitySignals = asList(account.facility_level_signals, 'signals')
  const accountInsights = asList(account.account_level_insights, 'insights')
  const facilityInsights = asList(account.facility_level_insights, 'insights')
  const accountContext = account.account_level_context || {}

  for (const facility of facilities) {
    const siteAddress = String(facility.address || '').trim()
    if (!siteAddress) {
      skipped += 1
      continue
    }

    const row = {
      customer_id: customerId,
      site_id: null,
      account_id: null,
      assigned_via: 'dev_added_site',
      site_address: siteAddress,
      abm_account_id: account.id,
      notes: facility.notes || '',
      account_level_signals: accountSignals,
      facility_level_signals: filterByFacility(facilitySignals, siteAddress),
      account_level_insights: accountInsights,
      facility_level_insights: filterByFacility(facilityInsights, siteAddress),
      account_level_context: accountContext,
      site_level_context: siteContextForAddress(siteAddress, account),
      updated_at: new Date().toISOString(),
    }

    // Upsert on (customer_id, site_address) unique index
    const { data: existing, error: findErr } = await sb
      .from('automatisor_customer_sites')
      .select('customer_site_id')
      .eq('customer_id', customerId)
      .eq('site_address', siteAddress)
      .maybeSingle()

    if (findErr) {
      console.error(`Lookup failed for ${siteAddress}:`, findErr.message)
      process.exit(1)
    }

    if (existing?.customer_site_id) {
      const { error: updErr } = await sb
        .from('automatisor_customer_sites')
        .update(row)
        .eq('customer_site_id', existing.customer_site_id)
      if (updErr) {
        console.error(`Update failed for ${siteAddress}:`, updErr.message)
        process.exit(1)
      }
    } else {
      const { error: insErr } = await sb.from('automatisor_customer_sites').insert(row)
      if (insErr) {
        console.error(`Insert failed for ${siteAddress}:`, insErr.message)
        process.exit(1)
      }
    }

    upserted += 1
    console.log(`OK  ${account.account_name} → ${siteAddress}`)
  }
}

console.log(`\nDone. Upserted ${upserted} site row(s), skipped ${skipped}.`)

/**
 * Seed team portfolio (Accounts / Facilities pages — not project membership):
 *   automatisor_team_account
 *   automatisor_team_site
 *
 * Prerequisites:
 *   - migrate_automatisor_team.sql
 *   - migrate_automatisor_team_portfolio.sql
 *
 * Usage:
 *   node scripts/seed-automatisor-team-portfolio.mjs
 *
 * Sources accounts/sites from ABM_poc (matched to platform accounts / account_sites)
 * and also copies anything already on the team's projects.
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

function unwrapList(raw, nestedKey) {
  if (Array.isArray(raw)) return raw
  if (raw && typeof raw === 'object' && Array.isArray(raw[nestedKey])) return raw[nestedKey]
  return []
}

function normalizeAddress(address) {
  return String(address || '')
    .toLowerCase()
    .replace(/[.,#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function normalizeDomain(domain) {
  return String(domain || '')
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0]
    .trim()
}

function addressesMatch(a, b) {
  const na = normalizeAddress(a)
  const nb = normalizeAddress(b)
  if (!na || !nb) return false
  return na === nb || na.includes(nb) || nb.includes(na)
}

async function resolveTeamId(sb, customerId) {
  const envTeam = String(process.env.VITE_ABM_TEAM_ID || '').trim()
  if (envTeam) return envTeam

  const { data, error } = await sb
    .from('automatisor_team_member')
    .select('team_id, role')
    .eq('customer_id', customerId)
    .order('created_at', { ascending: true })
  if (error) throw new Error(error.message)
  if (!data?.length) throw new Error('No team membership for customer')
  return (data.find((r) => r.role === 'admin') || data[0]).team_id
}

async function ensureTeamAccount(sb, teamId, accountId) {
  const { data: exists } = await sb
    .from('automatisor_team_account')
    .select('id')
    .eq('team_id', teamId)
    .eq('account_id', accountId)
    .maybeSingle()
  if (exists) return false
  const { error } = await sb.from('automatisor_team_account').insert({ team_id: teamId, account_id: accountId })
  if (error) throw new Error(`team_account insert: ${error.message}`)
  return true
}

async function ensureTeamSite(sb, teamId, accountId, siteId) {
  const { data: exists } = await sb
    .from('automatisor_team_site')
    .select('id')
    .eq('team_id', teamId)
    .eq('site_id', siteId)
    .maybeSingle()
  if (exists) return false
  const { error } = await sb.from('automatisor_team_site').insert({
    team_id: teamId,
    account_id: accountId,
    site_id: siteId,
  })
  if (error) throw new Error(`team_site insert: ${error.message}`)
  return true
}

loadEnvLocal()

const url = process.env.VITE_SUPABASE_URL
const key = process.env.VITE_SUPABASE_ANON_KEY
const customerId = process.env.VITE_ABM_CHAT_CUSTOMER_ID

if (!url || !key || !customerId) {
  console.error('Missing VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, or VITE_ABM_CHAT_CUSTOMER_ID')
  process.exit(1)
}

const sb = createClient(url, key)

let teamId
try {
  teamId = await resolveTeamId(sb, customerId)
} catch (err) {
  console.error(err.message)
  process.exit(1)
}
console.log(`Seeding team portfolio for team_id=${teamId}`)

// Probe tables
{
  const { error } = await sb.from('automatisor_team_account').select('id').limit(1)
  if (error) {
    console.error(
      `automatisor_team_account not available (${error.message}). Run migrate_automatisor_team_portfolio.sql first.`,
    )
    process.exit(1)
  }
}

let accountsAdded = 0
let sitesAdded = 0
const unmatched = []

// 1) Legacy ABM_poc source (skipped if that table has been dropped)
const { data: abmRows, error: abmErr } = await sb
  .from('ABM_poc')
  .select('id, account_name, account_domain, facilities')
  .eq('customer_id', customerId)

if (abmErr) {
  console.warn('ABM_poc unavailable (retired). Skipping that source:', abmErr.message)
}

for (const row of abmRows || []) {
  const domain = normalizeDomain(row.account_domain)
  let account = null
  if (domain) {
    const { data } = await sb
      .from('accounts')
      .select('account_id, company_name, account_domain')
      .ilike('account_domain', `%${domain}%`)
      .limit(1)
    account = data?.[0] || null
  }
  if (!account && row.account_name) {
    const { data } = await sb
      .from('accounts')
      .select('account_id, company_name, account_domain')
      .ilike('company_name', row.account_name)
      .limit(1)
    account = data?.[0] || null
  }
  if (!account) {
    console.warn(`  skip account (no platform match): ${row.account_name}`)
    continue
  }

  try {
    if (await ensureTeamAccount(sb, teamId, account.account_id)) {
      accountsAdded += 1
      console.log(`  + account ${account.company_name}`)
    }
  } catch (err) {
    console.error(err.message)
    continue
  }

  const facilities = unwrapList(row.facilities, 'facilities')
  const { data: sites } = await sb
    .from('account_sites')
    .select('site_id, account_id, full_address')
    .eq('account_id', account.account_id)

  for (const facility of facilities) {
    const match = (sites || []).find((s) => addressesMatch(s.full_address, facility.address))
    if (!match) {
      unmatched.push({ account: account.company_name, address: facility.address })
      continue
    }
    try {
      if (await ensureTeamSite(sb, teamId, account.account_id, match.site_id)) {
        sitesAdded += 1
        console.log(`  + site ${match.full_address}`)
      }
    } catch (err) {
      console.error(err.message)
    }
  }
}

// 2) Copy from project membership under this team
const { data: projAccounts } = await sb
  .from('automatisor_project_account')
  .select('account_id')
  .eq('team_id', teamId)
for (const row of projAccounts || []) {
  try {
    if (await ensureTeamAccount(sb, teamId, row.account_id)) accountsAdded += 1
  } catch (err) {
    console.error(err.message)
  }
}

const { data: projSites } = await sb
  .from('automatisor_project_site')
  .select('account_id, site_id')
  .eq('team_id', teamId)
for (const row of projSites || []) {
  try {
    if (await ensureTeamSite(sb, teamId, row.account_id, row.site_id)) sitesAdded += 1
  } catch (err) {
    console.error(err.message)
  }
}

if (unmatched.length) {
  console.warn('Unmatched facilities:')
  for (const u of unmatched) console.warn(`  - ${u.account}: ${u.address}`)
}

const { count: acctTotal } = await sb
  .from('automatisor_team_account')
  .select('*', { count: 'exact', head: true })
  .eq('team_id', teamId)
const { count: siteTotal } = await sb
  .from('automatisor_team_site')
  .select('*', { count: 'exact', head: true })
  .eq('team_id', teamId)

console.log('\nDone.')
console.log(
  JSON.stringify(
    {
      teamId,
      accountsAdded,
      sitesAdded,
      teamAccountsTotal: acctTotal,
      teamSitesTotal: siteTotal,
    },
    null,
    2,
  ),
)

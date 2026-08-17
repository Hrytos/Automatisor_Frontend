/**
 * Seed team-scoped project + campaign + membership from ABM_poc.
 *
 * Prerequisites (Supabase SQL editor, in order):
 *   1. migrate_automatisor_team.sql
 *   2. migrate_automatisor_project_campaign.sql  (if tables not created yet)
 *
 * Usage:
 *   node scripts/seed-automatisor-project.mjs
 *
 * Signup model mirrored here:
 *   customer_id (identity) → default team (admin) → projects under team_id
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const PROJECT_NAME = 'Modex 2026 Target list'
const OWNER_NAME = 'Jason Wells'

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

async function ensureDefaultTeam(sb, customerId) {
  const { data: memberships, error: memErr } = await sb
    .from('automatisor_team_member')
    .select('team_id, role')
    .eq('customer_id', customerId)
    .order('created_at', { ascending: true })

  if (memErr) {
    throw new Error(
      `automatisor_team_member not readable (${memErr.message}). Run migrate_automatisor_team.sql first.`,
    )
  }

  if (memberships?.length) {
    const admin = memberships.find((m) => m.role === 'admin') || memberships[0]
    return admin.team_id
  }

  const { data: customer } = await sb
    .from('automatisor_customer')
    .select('full_name, email')
    .eq('customer_id', customerId)
    .maybeSingle()

  const label =
    (customer?.full_name && String(customer.full_name).trim()) ||
    (customer?.email && String(customer.email).trim()) ||
    'User'

  const { data: abmSol } = await sb
    .from('automatisor_team')
    .select('solution')
    .not('solution', 'is', null)
    .limit(1)
    .maybeSingle()

  const { data: team, error: teamErr } = await sb
    .from('automatisor_team')
    .insert({
      name: `${label}'s Team`,
      solution: (abmSol?.solution && String(abmSol.solution).trim()) || null,
    })
    .select('team_id')
    .single()

  if (teamErr) {
    throw new Error(`Failed to create default team: ${teamErr.message}`)
  }

  const { error: linkErr } = await sb.from('automatisor_team_member').insert({
    team_id: team.team_id,
    customer_id: customerId,
    role: 'admin',
  })
  if (linkErr) {
    throw new Error(`Failed to link customer to team: ${linkErr.message}`)
  }

  console.log(`Created default team ${team.team_id} (admin)`)
  return team.team_id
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
  teamId = await ensureDefaultTeam(sb, customerId)
} catch (err) {
  console.error(err.message)
  process.exit(1)
}
console.log(`Using team_id=${teamId} for customer_id=${customerId}`)

const { data: abmRows, error: abmErr } = await sb
  .from('ABM_poc')
  .select(
    'id, account_name, account_domain, goal, messaging_content, campaign_sequence, sequence_selection, engagement_heatmap, facilities, people',
  )
  .eq('customer_id', customerId)
  .order('created_at', { ascending: true })

if (abmErr || !abmRows?.length) {
  console.warn(
    'ABM_poc is retired. This one-time seed is no longer needed; portfolio already lives on team tables.',
  )
  if (abmErr) console.warn(abmErr.message)
  process.exit(0)
}

console.log(`Loaded ${abmRows.length} ABM_poc account(s)`)

const platformByAbmId = new Map()
for (const row of abmRows) {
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
    console.warn(`  No platform account for ${row.account_name} (${row.account_domain}) — skipping`)
    continue
  }
  platformByAbmId.set(row.id, { abm: row, account })
  console.log(`  ${row.account_name} → ${account.account_id}`)
}

if (!platformByAbmId.size) {
  console.error('No ABM accounts could be matched to platform accounts.')
  process.exit(1)
}

// Project scoped by team
let projectId
{
  const { data: existing } = await sb
    .from('automatisor_project')
    .select('project_id')
    .eq('team_id', teamId)
    .eq('name', PROJECT_NAME)
    .maybeSingle()

  if (existing?.project_id) {
    projectId = existing.project_id
    const { error } = await sb
      .from('automatisor_project')
      .update({
        team_id: teamId,
        status: 'Active',
        owner_name: OWNER_NAME,
      })
      .eq('project_id', projectId)
    if (error) console.warn('Project update warning:', error.message)
    console.log(`Reusing project ${projectId}`)
  } else {
    const { data: created, error } = await sb
      .from('automatisor_project')
      .insert({
        team_id: teamId,
        name: PROJECT_NAME,
        status: 'Active',
        owner_name: OWNER_NAME,
        description: 'Seeded from ABM_poc for Prospect migration',
      })
      .select('project_id')
      .single()
    if (error) {
      console.error('Failed to create project:', error.message)
      process.exit(1)
    }
    projectId = created.project_id
    console.log(`Created project ${projectId}`)
  }
}

const primaryAbm =
  [...platformByAbmId.values()].find((x) => /target/i.test(x.abm.account_name))?.abm ||
  [...platformByAbmId.values()][0].abm

let campaignId
{
  const { data: existing } = await sb
    .from('automatisor_campaign')
    .select('campaign_id')
    .eq('project_id', projectId)
    .eq('name', PROJECT_NAME)
    .maybeSingle()

  const payload = {
    project_id: projectId,
    team_id: teamId,
    name: PROJECT_NAME,
    status: 'Active',
    goal: primaryAbm.goal || 'get signups for an upcoming webinar',
    messaging_content: primaryAbm.messaging_content || {},
    campaign_sequence: primaryAbm.campaign_sequence || [],
    sequence_selection: primaryAbm.sequence_selection || { min: 3, max: 5 },
    engagement_heatmap: primaryAbm.engagement_heatmap || null,
    tags: ['Retail', 'Enterprise', 'Jason'],
    started_on: '2026-02-03',
    latest_update: 'Engagement from site leader at Target - Oconomowac, WI',
  }

  if (existing?.campaign_id) {
    const { error } = await sb.from('automatisor_campaign').update(payload).eq('campaign_id', existing.campaign_id)
    if (error) {
      console.error('Failed to update campaign:', error.message)
      process.exit(1)
    }
    campaignId = existing.campaign_id
    console.log(`Updated campaign ${campaignId}`)
  } else {
    const { data: created, error } = await sb
      .from('automatisor_campaign')
      .insert(payload)
      .select('campaign_id')
      .single()
    if (error) {
      console.error('Failed to create campaign:', error.message)
      process.exit(1)
    }
    campaignId = created.campaign_id
    console.log(`Created campaign ${campaignId}`)
  }
}

let accountLinks = 0
for (const { account } of platformByAbmId.values()) {
  const { data: exists } = await sb
    .from('automatisor_project_account')
    .select('id')
    .eq('project_id', projectId)
    .eq('account_id', account.account_id)
    .maybeSingle()
  if (exists) {
    await sb.from('automatisor_project_account').update({ team_id: teamId }).eq('id', exists.id)
    accountLinks += 1
    continue
  }
  const { error: insErr } = await sb.from('automatisor_project_account').insert({
    project_id: projectId,
    team_id: teamId,
    account_id: account.account_id,
  })
  if (insErr) {
    console.error(`  account link failed ${account.company_name}:`, insErr.message)
    continue
  }
  accountLinks += 1
}
console.log(`Project accounts linked: ${accountLinks}`)

// Link every ABM facility that resolves to a platform account_sites row
let siteLinks = 0
const unmatchedAbmFacilities = []

for (const { abm, account } of platformByAbmId.values()) {
  const facilities = unwrapList(abm.facilities, 'facilities')
  const { data: sites, error: sitesErr } = await sb
    .from('account_sites')
    .select('site_id, account_id, full_address')
    .eq('account_id', account.account_id)
  if (sitesErr) {
    console.error(`  sites load failed for ${account.company_name}:`, sitesErr.message)
    continue
  }

  for (const facility of facilities) {
    const match = (sites || []).find((s) => addressesMatch(s.full_address, facility.address))
    if (!match) {
      unmatchedAbmFacilities.push({ account: account.company_name, address: facility.address })
      continue
    }
    const { data: exists } = await sb
      .from('automatisor_project_site')
      .select('id')
      .eq('project_id', projectId)
      .eq('site_id', match.site_id)
      .maybeSingle()
    if (exists) {
      await sb.from('automatisor_project_site').update({ team_id: teamId }).eq('id', exists.id)
      siteLinks += 1
      continue
    }
    const { error: insErr } = await sb.from('automatisor_project_site').insert({
      project_id: projectId,
      team_id: teamId,
      account_id: account.account_id,
      site_id: match.site_id,
    })
    if (insErr) {
      console.error(`  site link failed ${facility.address}:`, insErr.message)
      continue
    }
    siteLinks += 1
    console.log(`  site → ${match.full_address}`)
  }
}

if (unmatchedAbmFacilities.length) {
  console.warn('Unmatched facilities (no account_sites row):')
  for (const u of unmatchedAbmFacilities) console.warn(`  - ${u.account}: ${u.address}`)
}
console.log(`Project sites linked: ${siteLinks}`)

let contactLinks = 0
for (const { account } of platformByAbmId.values()) {
  const { data: teamContacts } = await sb
    .from('automatisor_team_contact')
    .select('id, account_id')
    .eq('team_id', teamId)
    .eq('account_id', account.account_id)
    .limit(50)
  for (const teamContact of teamContacts || []) {
    const { data: exists } = await sb
      .from('automatisor_project_contact')
      .select('id')
      .eq('project_id', projectId)
      .eq('team_contact_id', teamContact.id)
      .maybeSingle()
    if (exists) {
      await sb.from('automatisor_project_contact').update({ team_id: teamId }).eq('id', exists.id)
      contactLinks += 1
      continue
    }
    const { error: insErr } = await sb.from('automatisor_project_contact').insert({
      project_id: projectId,
      team_id: teamId,
      account_id: account.account_id,
      team_contact_id: teamContact.id,
    })
    if (!insErr) contactLinks += 1
  }
}
console.log(
  contactLinks
    ? `Project contacts linked: ${contactLinks}`
    : 'Project contacts linked: 0 (no platform contacts on these accounts yet)',
)

console.log('\nDone.')
console.log(
  JSON.stringify(
    {
      teamId,
      projectId,
      campaignId,
      accounts: accountLinks,
      sitesActive: siteLinks,
      contacts: contactLinks,
    },
    null,
    2,
  ),
)

/**
 * Seed team people portfolio:
 *   1) Upsert ABM_poc.people into platform contacts
 *   2) Link automatisor_team_contact (People page)
 *   3) Link automatisor_project_contact for project accounts
 *
 * Prerequisites:
 *   - migrate_automatisor_team.sql
 *   - migrate_automatisor_team_contact.sql
 *   - team + project already seeded (accounts matched)
 *
 * Usage:
 *   node scripts/seed-automatisor-team-people.mjs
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

function normalizeDomain(domain) {
  return String(domain || '')
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0]
    .trim()
}

function normalizeLinkedin(url) {
  return String(url || '')
    .toLowerCase()
    .replace(/\/+$/, '')
    .trim()
}

function splitName(fullName) {
  const parts = String(fullName || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (!parts.length) return { first_name: null, last_name: null }
  if (parts.length === 1) return { first_name: parts[0], last_name: null }
  return { first_name: parts[0], last_name: parts.slice(1).join(' ') }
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

async function resolvePlatformAccount(sb, row) {
  const domain = normalizeDomain(row.account_domain)
  if (domain) {
    const { data } = await sb
      .from('accounts')
      .select('account_id, company_name, account_domain')
      .ilike('account_domain', `%${domain}%`)
      .limit(1)
    if (data?.[0]) return data[0]
  }
  if (row.account_name) {
    const { data } = await sb
      .from('accounts')
      .select('account_id, company_name, account_domain')
      .ilike('company_name', row.account_name)
      .limit(1)
    if (data?.[0]) return data[0]
  }
  return null
}

async function findExistingContact(sb, accountId, person) {
  const linkedin = normalizeLinkedin(person.linkedinUrl)
  if (linkedin) {
    const { data } = await sb
      .from('contacts')
      .select('id, account_id, full_name, linkedin_url, metadata')
      .eq('account_id', accountId)
      .ilike('linkedin_url', `%${linkedin.replace(/^https?:\/\//, '').replace(/^www\./, '')}%`)
      .limit(5)
    const exact = (data || []).find((c) => normalizeLinkedin(c.linkedin_url) === linkedin)
    if (exact) return exact
    if (data?.length === 1) return data[0]
  }

  const name = String(person.name || '').trim()
  if (name) {
    const { data } = await sb
      .from('contacts')
      .select('id, account_id, full_name, linkedin_url, metadata')
      .eq('account_id', accountId)
      .ilike('full_name', name)
      .limit(1)
    if (data?.[0]) return data[0]
  }
  return null
}

async function upsertContact(sb, account, person) {
  const existing = await findExistingContact(sb, account.account_id, person)
  const { first_name, last_name } = splitName(person.name)
  const payload = {
    account_id: account.account_id,
    company_name: account.company_name,
    full_name: String(person.name || '').trim() || null,
    first_name,
    last_name,
    job_title: person.designation || person.headline || null,
    location: person.location || null,
    linkedin_url: person.linkedinUrl || null,
    headline: person.headline || null,
    summary: person.about || null,
    metadata: {
      ...(existing?.metadata && typeof existing.metadata === 'object' ? existing.metadata : {}),
      abm_key: person.key ?? null,
      department: person.department || null,
      seniority: person.seniority || null,
      source: 'ABM_poc.people',
    },
  }

  if (existing) {
    const { data, error } = await sb
      .from('contacts')
      .update(payload)
      .eq('id', existing.id)
      .select('id')
      .single()
    if (error) throw new Error(`contacts update: ${error.message}`)
    return { id: data.id, created: false }
  }

  const { data, error } = await sb.from('contacts').insert(payload).select('id').single()
  if (error) throw new Error(`contacts insert: ${error.message}`)
  return { id: data.id, created: true }
}

async function ensureTeamContact(sb, teamId, accountId, contactId, metadata) {
  const { data: exists } = await sb
    .from('automatisor_team_contact')
    .select('id, metadata')
    .eq('team_id', teamId)
    .eq('contact_id', contactId)
    .maybeSingle()

  if (exists) {
    const { error } = await sb
      .from('automatisor_team_contact')
      .update({
        account_id: accountId,
        metadata: { ...(exists.metadata || {}), ...metadata },
      })
      .eq('id', exists.id)
    if (error) throw new Error(`team_contact update: ${error.message}`)
    return { id: exists.id, created: false }
  }

  const { data, error } = await sb
    .from('automatisor_team_contact')
    .insert({
      team_id: teamId,
      account_id: accountId,
      contact_id: contactId,
      metadata,
    })
    .select('id')
    .single()
  if (error) throw new Error(`team_contact insert: ${error.message}`)
  return { id: data.id, created: true }
}

async function ensureProjectContact(sb, projectId, teamId, accountId, teamContactId) {
  const { data: exists } = await sb
    .from('automatisor_project_contact')
    .select('id')
    .eq('project_id', projectId)
    .eq('team_contact_id', teamContactId)
    .maybeSingle()
  if (exists) return false

  const { error } = await sb.from('automatisor_project_contact').insert({
    project_id: projectId,
    team_id: teamId,
    account_id: accountId,
    team_contact_id: teamContactId,
  })
  if (error) throw new Error(`project_contact insert: ${error.message}`)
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
console.log(`Seeding team people for team_id=${teamId}`)

{
  const { error } = await sb.from('automatisor_team_contact').select('id').limit(1)
  if (error) {
    console.error(
      `automatisor_team_contact not available (${error.message}). Run migrate_automatisor_team_contact.sql first.`,
    )
    process.exit(1)
  }
}

const { data: projects } = await sb
  .from('automatisor_project')
  .select('project_id, name')
  .eq('team_id', teamId)
  .order('created_at', { ascending: true })
const projectIds = (projects || []).map((p) => p.project_id)
const projectAccountIds = new Set()
if (projectIds.length) {
  const { data: pa } = await sb
    .from('automatisor_project_account')
    .select('project_id, account_id')
    .in('project_id', projectIds)
  for (const row of pa || []) projectAccountIds.add(`${row.project_id}:${row.account_id}`)
}

const { data: abmRows, error: abmErr } = await sb
  .from('ABM_poc')
  .select('id, account_name, account_domain, people')
  .eq('customer_id', customerId)

if (abmErr || !abmRows?.length) {
  console.warn('ABM_poc is retired. Skip this seed; people already live on contacts / team_contact.')
  if (abmErr) console.warn(abmErr.message)
  process.exit(0)
}

let contactsCreated = 0
let contactsUpdated = 0
let teamLinksAdded = 0
let projectLinksAdded = 0
let skipped = 0

for (const row of abmRows || []) {
  const account = await resolvePlatformAccount(sb, row)
  if (!account) {
    console.warn(`  skip account (no platform match): ${row.account_name}`)
    skipped += unwrapList(row.people, 'people').length
    continue
  }

  const people = unwrapList(row.people, 'people')
  console.log(`\n${account.company_name}: ${people.length} people`)

  for (const person of people) {
    if (!String(person.name || '').trim()) {
      skipped += 1
      continue
    }

    try {
      const { id: contactId, created } = await upsertContact(sb, account, person)
      if (created) contactsCreated += 1
      else contactsUpdated += 1

      const metadata = {
        department: person.department || 'Others',
        seniority: person.seniority || 'Execution',
        isTarget: !!person.isTarget,
        cohorts: Number.isFinite(Number(person.cohorts)) ? Number(person.cohorts) : 0,
        abm_account_id: row.id,
        abm_key: person.key ?? null,
      }

      const { id: teamContactId, created: teamCreated } = await ensureTeamContact(
        sb,
        teamId,
        account.account_id,
        contactId,
        metadata,
      )
      if (teamCreated) {
        teamLinksAdded += 1
        console.log(`  + team ${person.name}`)
      }

      // Cohort membership: link isTarget people onto every project that includes this account
      if (person.isTarget) {
        for (const projectId of projectIds) {
          if (!projectAccountIds.has(`${projectId}:${account.account_id}`)) continue
          if (await ensureProjectContact(sb, projectId, teamId, account.account_id, teamContactId)) {
            projectLinksAdded += 1
          }
        }
      }
    } catch (err) {
      console.error(`  ! ${person.name}: ${err.message}`)
      skipped += 1
    }
  }
}

const { count: teamTotal } = await sb
  .from('automatisor_team_contact')
  .select('*', { count: 'exact', head: true })
  .eq('team_id', teamId)

const { count: projectTotal } = await sb
  .from('automatisor_project_contact')
  .select('*', { count: 'exact', head: true })
  .eq('team_id', teamId)

console.log('\nDone.')
console.log(
  JSON.stringify(
    {
      teamId,
      contactsCreated,
      contactsUpdated,
      teamLinksAdded,
      projectLinksAdded,
      skipped,
      teamContactsTotal: teamTotal,
      projectContactsTotal: projectTotal,
    },
    null,
    2,
  ),
)

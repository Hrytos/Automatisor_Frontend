/**
 * Link an existing platform account and its sites onto one team.
 * Does not delete rows and does not change the team plan.
 *
 * Usage:
 *   node scripts/link-geodis-team.mjs
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const TEAM_ID = String(process.argv[2] || '4fe204a3-1da9-429d-8f5e-9e24dad7b8f4').trim()
const ACCOUNT_ID = 'd9b26f7b-58b6-4c9a-a979-c01e5e20badc'
const SITE_IDS = [
  'bda6f967-31c7-4b2f-8320-dbea3f5d7756',
  '943dd6ee-e94d-47da-bbd6-4900fc6bed2b',
  '44d0b510-68b1-43a2-94d7-7cf60ba4df0e',
  '4a902700-8eb6-4037-b801-2b3c28042f91',
  'b7901e6f-2fbd-4ee2-94b8-cf00546cea2a',
]

function loadEnvLocal() {
  const path = resolve(process.cwd(), '.env.local')
  const text = readFileSync(path, 'utf8')
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.trim().startsWith('#')) continue
    const match = line.match(/^([^#=]+)=(.*)$/)
    if (!match) continue
    process.env[match[1].trim()] = match[2].trim()
  }
}

function deptSen(contact) {
  const meta = contact?.metadata && typeof contact.metadata === 'object' ? contact.metadata : {}
  return {
    department: String(contact?.department || meta.department || 'Others').trim() || 'Others',
    seniority: String(contact?.seniority || meta.seniority || 'Execution').trim() || 'Execution',
  }
}

loadEnvLocal()

const url = process.env.VITE_SUPABASE_URL
const key = process.env.VITE_SUPABASE_ANON_KEY
if (!url || !key) {
  console.error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY')
  process.exit(1)
}

const sb = createClient(url, key)

const { data: account, error: accountErr } = await sb
  .from('accounts')
  .select('account_id, company_name')
  .eq('account_id', ACCOUNT_ID)
  .maybeSingle()
if (accountErr) throw new Error(accountErr.message)
if (!account || !/geodis/i.test(account.company_name || '')) {
  throw new Error(`Account ${ACCOUNT_ID} is not GEODIS`)
}

const { data: sites, error: siteErr } = await sb
  .from('account_sites')
  .select('site_id')
  .eq('account_id', ACCOUNT_ID)
  .in('site_id', SITE_IDS)
if (siteErr) throw new Error(siteErr.message)
const found = new Set((sites || []).map((row) => row.site_id))
const missing = SITE_IDS.filter((id) => !found.has(id))
if (missing.length) throw new Error(`Sites not on GEODIS: ${missing.join(', ')}`)

const { data: existingAccount, error: existingAccountErr } = await sb
  .from('automatisor_team_account')
  .select('id')
  .eq('team_id', TEAM_ID)
  .eq('account_id', ACCOUNT_ID)
  .maybeSingle()
if (existingAccountErr) throw new Error(existingAccountErr.message)
if (!existingAccount) {
  const { error } = await sb.from('automatisor_team_account').insert({
    team_id: TEAM_ID,
    account_id: ACCOUNT_ID,
  })
  if (error) throw new Error(error.message)
}

const { data: contacts, error: contactErr } = await sb
  .from('contacts')
  .select('id, department, seniority, metadata')
  .eq('account_id', ACCOUNT_ID)
if (contactErr) throw new Error(contactErr.message)

const { data: linkedContacts, error: linkedErr } = await sb
  .from('automatisor_team_contact')
  .select('contact_id')
  .eq('team_id', TEAM_ID)
if (linkedErr) throw new Error(linkedErr.message)
const linked = new Set((linkedContacts || []).map((row) => row.contact_id))
let contactsAdded = 0
for (const contact of contacts || []) {
  if (linked.has(contact.id)) continue
  const { department, seniority } = deptSen(contact)
  const { error } = await sb.from('automatisor_team_contact').insert({
    team_id: TEAM_ID,
    account_id: ACCOUNT_ID,
    contact_id: contact.id,
    department,
    seniority,
    metadata: { isTarget: false, cohorts: 0 },
  })
  if (error) throw new Error(error.message)
  contactsAdded += 1
}

let { data: accountResearch, error: researchErr } = await sb
  .from('automatisor_account_research')
  .select('id')
  .eq('account_id', ACCOUNT_ID)
  .maybeSingle()
if (researchErr) throw new Error(researchErr.message)
if (!accountResearch) {
  const { data, error } = await sb
    .from('automatisor_account_research')
    .insert({ account_id: ACCOUNT_ID })
    .select('id')
    .single()
  if (error) throw new Error(error.message)
  accountResearch = data
}

const { data: accountData, error: accountDataErr } = await sb
  .from('automatisor_team_account_data')
  .select('id')
  .eq('team_id', TEAM_ID)
  .eq('account_id', ACCOUNT_ID)
  .maybeSingle()
if (accountDataErr) throw new Error(accountDataErr.message)
if (!accountData) {
  const { error } = await sb.from('automatisor_team_account_data').insert({
    team_id: TEAM_ID,
    account_id: ACCOUNT_ID,
    account_research_id: accountResearch.id,
    account_level_signals: {},
    account_level_insights: {},
  })
  if (error) throw new Error(error.message)
}

let sitesAdded = 0
for (const siteId of SITE_IDS) {
  const { data: existingSite, error: existingSiteErr } = await sb
    .from('automatisor_team_site')
    .select('id')
    .eq('team_id', TEAM_ID)
    .eq('site_id', siteId)
    .maybeSingle()
  if (existingSiteErr) throw new Error(existingSiteErr.message)
  if (!existingSite) {
    const { error } = await sb.from('automatisor_team_site').insert({
      team_id: TEAM_ID,
      account_id: ACCOUNT_ID,
      site_id: siteId,
    })
    if (error) throw new Error(error.message)
    sitesAdded += 1
  }

  let { data: siteResearch, error: siteResearchErr } = await sb
    .from('automatisor_site_research')
    .select('id')
    .eq('site_id', siteId)
    .maybeSingle()
  if (siteResearchErr) throw new Error(siteResearchErr.message)
  if (!siteResearch) {
    const { data, error } = await sb
      .from('automatisor_site_research')
      .insert({ site_id: siteId, account_id: ACCOUNT_ID })
      .select('id')
      .single()
    if (error) throw new Error(error.message)
    siteResearch = data
  }

  const { data: siteData, error: siteDataErr } = await sb
    .from('automatisor_team_site_data')
    .select('id')
    .eq('team_id', TEAM_ID)
    .eq('site_id', siteId)
    .maybeSingle()
  if (siteDataErr) throw new Error(siteDataErr.message)
  if (!siteData) {
    const { error } = await sb.from('automatisor_team_site_data').insert({
      team_id: TEAM_ID,
      site_id: siteId,
      account_id: ACCOUNT_ID,
      site_research_id: siteResearch.id,
      facility_level_signals: {},
      facility_level_insights: {},
      solution_fit: null,
    })
    if (error) throw new Error(error.message)
  }
}

console.log(
  `Linked ${account.company_name} to team ${TEAM_ID}: ${sitesAdded} new sites, ${contactsAdded} new contacts, ${SITE_IDS.length} sites on the account.`,
)

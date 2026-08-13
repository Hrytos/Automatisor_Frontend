/**
 * Link existing platform contacts for given accounts onto automatisor_team_contact.
 *
 * Usage:
 *   node scripts/link-account-contacts-to-team.mjs
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const ACCOUNT_IDS = [
  'e68c4248-ee65-48e2-ac20-221aefd5bd1a',
  'a44a399c-e27f-48ab-b47f-d3dfb09637a6',
]
const TEAM_ID = 'aaad9ad0-2804-4a18-bf49-27a49e647853'
const DEFAULT_META = {
  department: 'Others',
  seniority: 'Execution',
  isTarget: false,
  cohorts: 0,
}

function loadEnvLocal() {
  const path = resolve(process.cwd(), '.env.local')
  const text = readFileSync(path, 'utf8')
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.trim().startsWith('#')) continue
    const m = line.match(/^([^#=]+)=(.*)$/)
    if (m) process.env[m[1].trim()] = m[2].trim()
  }
}

loadEnvLocal()

const url = process.env.VITE_SUPABASE_URL
const key = process.env.VITE_SUPABASE_ANON_KEY
if (!url || !key) {
  console.error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY in .env.local')
  process.exit(1)
}

const teamId = String(process.env.VITE_ABM_TEAM_ID || TEAM_ID).trim()
const sb = createClient(url, key)

const { data: contacts, error: cErr } = await sb
  .from('contacts')
  .select('id, account_id, full_name, job_title')
  .in('account_id', ACCOUNT_IDS)

if (cErr) {
  console.error('Failed to load contacts:', cErr.message)
  process.exit(1)
}

const rows = contacts || []
if (!rows.length) {
  console.log('No contacts found for those account ids.')
  process.exit(0)
}

console.log(`Team ${teamId}`)
console.log(`Found ${rows.length} contact(s) across ${ACCOUNT_IDS.length} account(s)`)

let added = 0
let skipped = 0

for (const contact of rows) {
  const { data: exists, error: findErr } = await sb
    .from('automatisor_team_contact')
    .select('id')
    .eq('team_id', teamId)
    .eq('contact_id', contact.id)
    .maybeSingle()
  if (findErr) {
    console.error(`Lookup failed for ${contact.full_name}:`, findErr.message)
    process.exit(1)
  }
  if (exists) {
    skipped += 1
    continue
  }

  const { error: insErr } = await sb.from('automatisor_team_contact').insert({
    team_id: teamId,
    account_id: contact.account_id,
    contact_id: contact.id,
    metadata: DEFAULT_META,
  })
  if (insErr) {
    console.error(`Insert failed for ${contact.full_name}:`, insErr.message)
    process.exit(1)
  }
  added += 1
  console.log(`  + ${contact.full_name || contact.id} (${contact.job_title || 'no title'})`)
}

console.log(`Done. Added ${added}, already on team ${skipped}.`)

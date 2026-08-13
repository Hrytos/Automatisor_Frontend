/**
 * Sync automatisor_project_contact for given accounts:
 * only people marked Target on team_contact.metadata join the cohort.
 *
 * Usage:
 *   node scripts/link-account-contacts-to-project.mjs
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const ACCOUNT_IDS = [
  'e68c4248-ee65-48e2-ac20-221aefd5bd1a',
  'a44a399c-e27f-48ab-b47f-d3dfb09637a6',
]
const TEAM_ID = 'aaad9ad0-2804-4a18-bf49-27a49e647853'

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

const { data: projectLinks, error: pErr } = await sb
  .from('automatisor_project_account')
  .select('project_id, account_id')
  .eq('team_id', teamId)
  .in('account_id', ACCOUNT_IDS)

if (pErr) {
  console.error('Failed to load project accounts:', pErr.message)
  process.exit(1)
}

if (!projectLinks?.length) {
  console.log('Those accounts are not in any project for this team.')
  process.exit(0)
}

const { data: teamPeople, error: tErr } = await sb
  .from('automatisor_team_contact')
  .select('contact_id, account_id, metadata')
  .eq('team_id', teamId)
  .in('account_id', ACCOUNT_IDS)

if (tErr) {
  console.error('Failed to load team contacts:', tErr.message)
  process.exit(1)
}

const targetedByAccount = new Map()
for (const row of teamPeople || []) {
  const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {}
  if (!meta.isTarget) continue
  if (!targetedByAccount.has(row.account_id)) targetedByAccount.set(row.account_id, [])
  targetedByAccount.get(row.account_id).push(row.contact_id)
}

let added = 0
let skipped = 0
let removed = 0

for (const link of projectLinks) {
  const wanted = new Set(targetedByAccount.get(link.account_id) || [])
  console.log(
    `Project ${link.project_id} / account ${link.account_id}: ${wanted.size} targeted contact(s)`,
  )

  const { data: existing, error: eErr } = await sb
    .from('automatisor_project_contact')
    .select('id, contact_id')
    .eq('project_id', link.project_id)
    .eq('account_id', link.account_id)
  if (eErr) {
    console.error('Failed to load project contacts:', eErr.message)
    process.exit(1)
  }

  const existingByContact = new Map((existing || []).map((row) => [row.contact_id, row.id]))

  for (const [contactId, rowId] of existingByContact) {
    if (wanted.has(contactId)) continue
    const { error: delErr } = await sb.from('automatisor_project_contact').delete().eq('id', rowId)
    if (delErr) {
      console.error(`Delete failed for ${contactId}:`, delErr.message)
      process.exit(1)
    }
    removed += 1
  }

  for (const contactId of wanted) {
    if (existingByContact.has(contactId)) {
      skipped += 1
      continue
    }
    const { error: insErr } = await sb.from('automatisor_project_contact').insert({
      project_id: link.project_id,
      team_id: teamId,
      account_id: link.account_id,
      contact_id: contactId,
    })
    if (insErr) {
      console.error(`Insert failed for ${contactId}:`, insErr.message)
      process.exit(1)
    }
    added += 1
  }
}

console.log(
  `Done. Added ${added} targeted project contact(s), already in cohort ${skipped}, removed ${removed} non-target(s).`,
)

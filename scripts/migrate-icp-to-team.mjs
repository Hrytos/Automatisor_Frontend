/**
 * ICP → team_id migration helper
 *
 * DDL (add team_id, drop customer_id) must run in Supabase SQL editor:
 *   supabase/migrate_abm_poc_icp_team.sql
 *
 * This script:
 *   1) Checks whether ABM_poc_icp is team-scoped
 *   2) Backfills team_id for any null rows (if customer_id column still exists)
 *   3) Prints status
 *
 * Usage:
 *   node scripts/migrate-icp-to-team.mjs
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

loadEnvLocal()

const url = process.env.VITE_SUPABASE_URL
const key = process.env.VITE_SUPABASE_ANON_KEY
const customerId = process.env.VITE_ABM_CHAT_CUSTOMER_ID

if (!url || !key) {
  console.error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY')
  process.exit(1)
}

const sb = createClient(url, key)

console.log('ICP migration check')
console.log('SQL to run in Supabase (if not done): supabase/migrate_abm_poc_icp_team.sql\n')

// Probe columns via select
const { data: sample, error: sampleErr } = await sb.from('ABM_poc_icp').select('*').limit(1)

if (sampleErr) {
  console.error('Cannot read ABM_poc_icp:', sampleErr.message)
  process.exit(1)
}

const cols = sample?.[0] ? Object.keys(sample[0]) : null
const hasTeamId = cols ? cols.includes('team_id') : null
const hasCustomerId = cols ? cols.includes('customer_id') : null

if (!sample?.length) {
  // Empty table — try selecting specific columns
  const teamProbe = await sb.from('ABM_poc_icp').select('team_id').limit(1)
  const custProbe = await sb.from('ABM_poc_icp').select('customer_id').limit(1)
  console.log('Table is empty.')
  console.log('  team_id column:', teamProbe.error ? `NO (${teamProbe.error.message})` : 'YES')
  console.log('  customer_id column:', custProbe.error ? `NO (${custProbe.error.message})` : 'YES')
  if (teamProbe.error || !custProbe.error) {
    console.log('\n→ Run supabase/migrate_abm_poc_icp_team.sql in the SQL editor, then re-run this script.')
  } else {
    console.log('\n✓ Schema looks team-scoped (empty table).')
  }
  process.exit(teamProbe.error ? 1 : 0)
}

console.log('Sample columns:', cols.join(', '))
console.log('has team_id:', hasTeamId)
console.log('has customer_id:', hasCustomerId)

if (!hasTeamId) {
  console.error('\n✗ team_id missing. Run supabase/migrate_abm_poc_icp_team.sql first.')
  process.exit(1)
}

// Backfill null team_ids using membership (only works while customer_id still exists)
if (hasCustomerId) {
  const { data: rows } = await sb
    .from('ABM_poc_icp')
    .select('icp_id, customer_id, team_id')
    .is('team_id', null)

  let filled = 0
  for (const row of rows || []) {
    if (!row.customer_id) continue
    const { data: mem } = await sb
      .from('automatisor_team_member')
      .select('team_id, role')
      .eq('customer_id', row.customer_id)
      .order('created_at', { ascending: true })
    const teamId = (mem?.find((m) => m.role === 'admin') || mem?.[0])?.team_id
    if (!teamId) {
      console.warn(`  no team for customer ${row.customer_id} (icp ${row.icp_id})`)
      continue
    }
    const { error } = await sb.from('ABM_poc_icp').update({ team_id: teamId }).eq('icp_id', row.icp_id)
    if (error) console.error(`  update failed ${row.icp_id}:`, error.message)
    else filled += 1
  }
  console.log(`Backfilled team_id on ${filled} row(s).`)

  // Also map this env customer's ICPs if any still wrong
  if (customerId) {
    const { data: mem } = await sb
      .from('automatisor_team_member')
      .select('team_id, role')
      .eq('customer_id', customerId)
    const teamId = (mem?.find((m) => m.role === 'admin') || mem?.[0])?.team_id
    if (teamId) {
      const { data: mine } = await sb.from('ABM_poc_icp').select('icp_id, team_id').eq('customer_id', customerId)
      let fixed = 0
      for (const row of mine || []) {
        if (row.team_id === teamId) continue
        const { error } = await sb.from('ABM_poc_icp').update({ team_id: teamId }).eq('icp_id', row.icp_id)
        if (!error) fixed += 1
      }
      if (fixed) console.log(`Aligned ${fixed} ICP row(s) to team ${teamId}`)
    }
  }

  console.log('\n→ customer_id still present. Finish with SQL:')
  console.log('   ALTER TABLE public."ABM_poc_icp" ALTER COLUMN team_id SET NOT NULL;')
  console.log('   ALTER TABLE public."ABM_poc_icp" DROP COLUMN IF EXISTS customer_id;')
  console.log('   (or re-run full supabase/migrate_abm_poc_icp_team.sql)')
  process.exit(0)
}

const { count } = await sb.from('ABM_poc_icp').select('*', { count: 'exact', head: true })
const { count: nullTeams } = await sb
  .from('ABM_poc_icp')
  .select('*', { count: 'exact', head: true })
  .is('team_id', null)

console.log(`\n✓ ICP is team-scoped. Rows: ${count}, null team_id: ${nullTeams ?? 0}`)
if (nullTeams) {
  console.error('Some rows still missing team_id — fix manually before relying on NOT NULL.')
  process.exit(1)
}

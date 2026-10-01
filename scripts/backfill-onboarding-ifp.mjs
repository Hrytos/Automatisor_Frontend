/**
 * Mark the oldest 3 ideal facility profiles on each team as setup defaults.
 * Does not delete profiles. Skips a row that already has metadata.source.
 *
 * The trial cap itself is plans.entitlements and must be applied with
 * scripts/migrate_ifp_limit.sql in the Supabase SQL editor. The anon key
 * cannot update the plans table.
 *
 * Usage:
 *   node scripts/backfill-onboarding-ifp.mjs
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
if (!url || !key) {
  console.error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY')
  process.exit(1)
}

const sb = createClient(url, key)
const PAGE = 1000
const rows = []

for (let from = 0; ; from += PAGE) {
  const { data, error } = await sb
    .from('ABM_poc_icp')
    .select('icp_id, team_id, created_at, metadata')
    .order('created_at', { ascending: true })
    .range(from, from + PAGE - 1)
  if (error) {
    console.error('Cannot read ABM_poc_icp:', error.message)
    process.exit(1)
  }
  rows.push(...(data || []))
  if (!data || data.length < PAGE) break
}

const byTeam = new Map()
for (const row of rows) {
  const teamId = row.team_id || ''
  if (!byTeam.has(teamId)) byTeam.set(teamId, [])
  byTeam.get(teamId).push(row)
}

let marked = 0
let already = 0
let failed = 0

for (const [teamId, teamRows] of byTeam) {
  teamRows.sort((a, b) => {
    const at = String(a.created_at || '')
    const bt = String(b.created_at || '')
    if (at !== bt) return at < bt ? -1 : 1
    return String(a.icp_id) < String(b.icp_id) ? -1 : 1
  })
  for (const row of teamRows.slice(0, 3)) {
    const meta = row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata) ? row.metadata : {}
    if (meta.source) {
      already += 1
      continue
    }
    const next = { ...meta, source: 'onboarding' }
    const { error } = await sb.from('ABM_poc_icp').update({ metadata: next }).eq('icp_id', row.icp_id)
    if (error) {
      failed += 1
      console.error(`Failed ${row.icp_id} on team ${teamId}:`, error.message)
      continue
    }
    marked += 1
  }
}

console.log(
  `Ideal facility profiles: ${rows.length} rows, ${byTeam.size} teams, ${marked} marked as setup, ${already} already marked, ${failed} failed.`,
)
if (failed) process.exit(1)

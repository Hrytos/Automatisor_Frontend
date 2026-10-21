import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createClient } from '@supabase/supabase-js'

export function loadEnvLocal() {
  const path = resolve(process.cwd(), '.env.local')
  const text = readFileSync(path, 'utf8')
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.trim().startsWith('#')) continue
    const m = line.match(/^([^#=]+)=(.*)$/)
    if (m) process.env[m[1].trim()] = m[2].trim()
  }
}

export function parseCliArgs() {
  const args = process.argv.slice(2)
  let teamId = ''
  let allTeams = false
  let listTeams = false
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--team-id' && args[i + 1]) {
      teamId = args[i + 1].trim()
      i += 1
    } else if (args[i] === '--all-teams') {
      allTeams = true
    } else if (args[i] === '--list-teams') {
      listTeams = true
    }
  }
  return { teamId, allTeams, listTeams }
}

/**
 * Resolve workspace team for CLI scripts.
 * Priority: --team-id → VITE_ABM_TEAM_ID → admin team for VITE_ABM_CHAT_CUSTOMER_ID.
 */
export async function resolveTeamId(sb, { cliTeamId } = {}) {
  const envTeam = String(process.env.VITE_ABM_TEAM_ID || cliTeamId || '').trim()
  if (envTeam) return envTeam

  const customerId = String(process.env.VITE_ABM_CHAT_CUSTOMER_ID || '').trim()
  if (!customerId) {
    const { data: teams, error: teamErr } = await sb
      .from('automatisor_team')
      .select('team_id, name')
      .order('created_at', { ascending: true })
    if (teamErr) throw new Error(teamErr.message)
    const list = teams || []
    if (list.length === 1) {
      const only = list[0].team_id
      console.info(
        `Using sole workspace team ${only}${list[0].name ? ` (${list[0].name})` : ''} — set VITE_ABM_TEAM_ID in .env.local to skip this message.`,
      )
      return only
    }
    throw new Error(
      list.length
        ? 'Multiple workspace teams found. Run: npm run regenerate:signals -- --list-teams then pass --team-id <uuid>, or set VITE_ABM_TEAM_ID in .env.local.'
        : 'No workspace teams in automatisor_team. Run with --list-teams or pass --team-id <uuid>.',
    )
  }

  const { data, error } = await sb
    .from('automatisor_team_member')
    .select('team_id, role')
    .eq('customer_id', customerId)
    .order('created_at', { ascending: true })
  if (error) throw new Error(error.message)
  if (!data?.length) throw new Error('No team membership for customer')
  return (data.find((r) => r.role === 'admin') || data[0]).team_id
}

export async function listAllTeamIds(sb) {
  const { data, error } = await sb.from('automatisor_team').select('team_id').order('created_at')
  if (error) throw new Error(error.message)
  return (data || []).map((row) => row.team_id)
}

function countByTeam(rows) {
  const out = new Map()
  for (const row of rows || []) {
    const id = String(row.team_id || '').trim()
    if (!id) continue
    out.set(id, (out.get(id) || 0) + 1)
  }
  return out
}

/** Print teams with portfolio counts (for picking --team-id). */
export async function printTeamPickList(sb) {
  const [{ data: teams, error: teamErr }, { data: accounts, error: acctErr }, { data: sites, error: siteErr }] =
    await Promise.all([
      sb.from('automatisor_team').select('team_id, name, created_at').order('created_at', { ascending: false }),
      sb.from('automatisor_team_account').select('team_id'),
      sb.from('automatisor_team_site').select('team_id'),
    ])
  if (teamErr) throw new Error(teamErr.message)
  if (acctErr) throw new Error(acctErr.message)
  if (siteErr) throw new Error(siteErr.message)

  const accountCounts = countByTeam(accounts)
  const siteCounts = countByTeam(sites)

  console.log('Team workspaces (use --team-id <uuid> or set VITE_ABM_TEAM_ID in .env.local):\n')
  for (const row of teams || []) {
    const id = row.team_id
    const name = row.name || '(unnamed)'
    const ac = accountCounts.get(id) || 0
    const sc = siteCounts.get(id) || 0
    console.log(`  ${id}  ${name}  —  ${ac} account(s), ${sc} site(s)`)
  }
  console.log('')
}

export function createSupabaseClient() {
  const url = process.env.VITE_SUPABASE_URL
  const key = process.env.VITE_SUPABASE_ANON_KEY
  if (!url || !key) {
    throw new Error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY in .env.local')
  }
  return createClient(url, key)
}

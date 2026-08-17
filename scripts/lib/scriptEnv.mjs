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
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--team-id' && args[i + 1]) {
      teamId = args[i + 1].trim()
      i += 1
    } else if (args[i] === '--all-teams') {
      allTeams = true
    }
  }
  return { teamId, allTeams }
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
    throw new Error(
      'Set --team-id <uuid>, or VITE_ABM_TEAM_ID, or VITE_ABM_CHAT_CUSTOMER_ID in .env.local',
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

export function createSupabaseClient() {
  const url = process.env.VITE_SUPABASE_URL
  const key = process.env.VITE_SUPABASE_ANON_KEY
  if (!url || !key) {
    throw new Error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY in .env.local')
  }
  return createClient(url, key)
}

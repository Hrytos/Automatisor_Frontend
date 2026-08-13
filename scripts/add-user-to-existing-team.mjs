/**
 * Add a login email to the existing Automatisor org/team (no new workspace).
 *
 * Usage:
 *   node scripts/add-user-to-existing-team.mjs krishna@automatisor.com <team_id>
 *   node scripts/add-user-to-existing-team.mjs <user_id> <team_id>
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const IDENTIFIER = String(process.argv[2] || '').trim()
const TEAM_ID = String(process.argv[3] || '').trim()
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const IS_USER_ID = UUID_RE.test(IDENTIFIER)
const EMAIL = IS_USER_ID ? '' : IDENTIFIER.toLowerCase()

function loadEnvLocal() {
  const path = resolve(process.cwd(), '.env.local')
  const text = readFileSync(path, 'utf8')
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.trim().startsWith('#')) continue
    const m = line.match(/^([^#=]+)=(.*)$/)
    if (m) process.env[m[1].trim()] = m[2].trim()
  }
}

function displayNameFromEmail(email) {
  return String(email || '')
    .split('@')[0]
    .replace(/[._-]+/g, ' ')
    .trim()
}

async function main() {
  if ((!EMAIL && !IS_USER_ID) || (EMAIL && !EMAIL.includes('@')) || !TEAM_ID) {
    throw new Error(
      'Usage: node scripts/add-user-to-existing-team.mjs <email|user_id> <team_id>',
    )
  }

  loadEnvLocal()
  const url = process.env.VITE_SUPABASE_URL
  const key = process.env.VITE_SUPABASE_ANON_KEY
  if (!url || !key) throw new Error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY')

  const sb = createClient(url, key)

  const { data: team, error: teamErr } = await sb
    .from('automatisor_team')
    .select('team_id, org_id, name')
    .eq('team_id', TEAM_ID)
    .single()
  if (teamErr) throw new Error(`Team lookup failed: ${teamErr.message}`)
  if (!team?.org_id) throw new Error(`Team ${TEAM_ID} has no org_id`)
  const org = { org_id: team.org_id }

  let user = null
  if (IS_USER_ID) {
    const { data, error } = await sb
      .from('automatisor_user')
      .select('user_id, org_id, email, full_name')
      .eq('user_id', IDENTIFIER)
      .single()
    if (error) throw new Error(`User lookup failed: ${error.message}`)
    user = data
  } else {
    const { data: existingUsers, error: userLookupErr } = await sb
      .from('automatisor_user')
      .select('user_id, org_id, email, full_name')
      .ilike('email', EMAIL)
      .order('created_at', { ascending: true })
    if (userLookupErr) throw new Error(`User lookup failed: ${userLookupErr.message}`)
    user = existingUsers?.[0] || null
  }

  const name = displayNameFromEmail(user?.email || EMAIL)

  if (!user) {
    if (IS_USER_ID) throw new Error(`No automatisor_user row for ${IDENTIFIER}`)
    const { data: created, error: userErr } = await sb
      .from('automatisor_user')
      .insert({
        org_id: org.org_id,
        email: EMAIL,
        full_name: name,
        first_name: name.split(' ')[0] || name,
      })
      .select('user_id, org_id, email, full_name')
      .single()
    if (userErr) throw new Error(`Failed to create user: ${userErr.message}`)
    user = created
  } else if (user.org_id !== org.org_id) {
    const { error: moveErr } = await sb
      .from('automatisor_user')
      .update({ org_id: org.org_id })
      .eq('user_id', user.user_id)
    if (moveErr) throw new Error(`Failed to move user onto existing org: ${moveErr.message}`)
    user = { ...user, org_id: org.org_id }
  }

  const { data: memberships, error: memLookupErr } = await sb
    .from('automatisor_team_member')
    .select('team_id, user_id, role')
    .eq('user_id', user.user_id)
  if (memLookupErr) throw new Error(`Membership lookup failed: ${memLookupErr.message}`)

  const alreadyOnTeam = (memberships || []).some((m) => m.team_id === team.team_id)
  if (!alreadyOnTeam) {
    const payload = {
      team_id: team.team_id,
      user_id: user.user_id,
      org_id: org.org_id,
      role: 'admin',
    }
    let { error: memErr } = await sb.from('automatisor_team_member').insert(payload)
    if (memErr && /org_id/i.test(memErr.message)) {
      ;({ error: memErr } = await sb.from('automatisor_team_member').insert({
        team_id: team.team_id,
        user_id: user.user_id,
        role: 'admin',
      }))
    }
    if (memErr) throw new Error(`Failed to add team membership: ${memErr.message}`)
  }

  const extraTeams = (memberships || []).filter((m) => m.team_id !== team.team_id)
  for (const extra of extraTeams) {
    const { error: delErr } = await sb
      .from('automatisor_team_member')
      .delete()
      .eq('user_id', user.user_id)
      .eq('team_id', extra.team_id)
    if (delErr) throw new Error(`Failed to remove extra membership: ${delErr.message}`)
  }

  console.log(`Moved ${user.email || user.user_id} onto team "${team.name}"`)
}

main().catch((err) => {
  console.error(err.message || err)
  process.exit(1)
})

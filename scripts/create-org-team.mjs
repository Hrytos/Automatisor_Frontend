/**
 * Create an ABM org + team (no user membership unless --email is passed).
 *
 * Usage:
 *   node scripts/create-org-team.mjs --org "Vecna Robotics" --domain vecnarobotics.com --team Sales
 *   node scripts/create-org-team.mjs --org "Vecna Robotics" --domain vecnarobotics.com --team Sales --email you@vecnarobotics.com
 */
import { createSupabaseClient, loadEnvLocal } from './lib/scriptEnv.mjs'

function parseArgs() {
  const args = process.argv.slice(2)
  const out = { org: '', domain: '', team: '', email: '' }
  for (let i = 0; i < args.length; i += 1) {
    const key = args[i]
    const val = args[i + 1]
    if (key === '--org' && val) {
      out.org = val.trim()
      i += 1
    } else if (key === '--domain' && val) {
      out.domain = val.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0]
      i += 1
    } else if (key === '--team' && val) {
      out.team = val.trim()
      i += 1
    } else if (key === '--email' && val) {
      out.email = val.trim().toLowerCase()
      i += 1
    }
  }
  return out
}

function displayNameFromEmail(email) {
  return String(email || '')
    .split('@')[0]
    .replace(/[._-]+/g, ' ')
    .trim()
}

const DEFAULT_SOLUTION = {
  solutions: [{ key: 1, description: '', goodFit: '', badFit: '' }],
}

loadEnvLocal()
const sb = createSupabaseClient()
const { org: orgName, domain, team: teamName, email } = parseArgs()

if (!orgName || !teamName) {
  console.error(
    'Usage: node scripts/create-org-team.mjs --org "Company Name" [--domain example.com] --team "Team Name" [--email user@example.com]',
  )
  process.exit(1)
}

let org = null
if (domain) {
  const { data: existingOrg } = await sb
    .from('automatisor_org')
    .select('org_id, company_name, company_domain')
    .eq('company_domain', domain)
    .maybeSingle()
  org = existingOrg
}

if (!org) {
  const { data: created, error: orgErr } = await sb
    .from('automatisor_org')
    .insert({
      company_name: orgName,
      company_domain: domain || null,
    })
    .select('org_id, company_name, company_domain')
    .single()
  if (orgErr) throw new Error(`Failed to create org: ${orgErr.message}`)
  org = created
  console.log(`Created org: ${org.company_name} (${org.org_id})`)
} else {
  console.log(`Using existing org: ${org.company_name} (${org.org_id})`)
}

const { data: existingTeam } = await sb
  .from('automatisor_team')
  .select('team_id, name, org_id')
  .eq('org_id', org.org_id)
  .eq('name', teamName)
  .maybeSingle()

let team = existingTeam
if (!team) {
  const { data: createdTeam, error: teamErr } = await sb
    .from('automatisor_team')
    .insert({
      org_id: org.org_id,
      name: teamName,
      solution: DEFAULT_SOLUTION,
      note: [],
      note_comments: [],
    })
    .select('team_id, name, org_id')
    .single()
  if (teamErr) throw new Error(`Failed to create team: ${teamErr.message}`)
  team = createdTeam
  console.log(`Created team: ${team.name} (${team.team_id})`)
} else {
  console.log(`Using existing team: ${team.name} (${team.team_id})`)
}

if (email) {
  let user = null
  const { data: users } = await sb
    .from('automatisor_user')
    .select('user_id, org_id, email, full_name')
    .ilike('email', email)
    .order('created_at', { ascending: true })
  user = users?.[0] || null

  if (!user) {
    const name = displayNameFromEmail(email)
    const { data: createdUser, error: userErr } = await sb
      .from('automatisor_user')
      .insert({
        org_id: org.org_id,
        email,
        full_name: name,
        first_name: name.split(' ')[0] || name,
      })
      .select('user_id, org_id, email, full_name')
      .single()
    if (userErr) throw new Error(`Failed to create user: ${userErr.message}`)
    user = createdUser
    console.log(`Created user: ${user.email} (${user.user_id})`)
  } else if (user.org_id !== org.org_id) {
    const { error: moveErr } = await sb
      .from('automatisor_user')
      .update({ org_id: org.org_id })
      .eq('user_id', user.user_id)
    if (moveErr) throw new Error(`Failed to move user onto org: ${moveErr.message}`)
    console.log(`Moved user ${user.email} onto org ${org.company_name}`)
  }

  const { data: membership } = await sb
    .from('automatisor_team_member')
    .select('team_id, user_id, role')
    .eq('team_id', team.team_id)
    .eq('user_id', user.user_id)
    .maybeSingle()

  if (!membership) {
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
    console.log(`Added ${user.email} to team "${team.name}" as admin`)
  } else {
    console.log(`${user.email} is already on team "${team.name}"`)
  }
}

console.log(
  JSON.stringify(
    {
      org_id: org.org_id,
      company_name: org.company_name,
      company_domain: org.company_domain,
      team_id: team.team_id,
      team_name: team.name,
    },
    null,
    2,
  ),
)

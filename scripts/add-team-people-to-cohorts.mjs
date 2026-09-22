/**
 * Add all automatisor_team_contact rows into every cohort (project) that includes their account.
 * Mirrors src/api/people.js addPeopleToProject (all team contacts for linked accounts).
 *
 * Usage:
 *   node scripts/add-team-people-to-cohorts.mjs --team-id <uuid>
 *   node scripts/add-team-people-to-cohorts.mjs --team-id <uuid> --account-id <uuid>
 */
import {
  createSupabaseClient,
  loadEnvLocal,
  parseCliArgs,
  resolveTeamId,
} from './lib/scriptEnv.mjs'

function parseExtraArgs() {
  const args = process.argv.slice(2)
  let accountId = ''
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--account-id' && args[i + 1]) {
      accountId = args[i + 1].trim()
      i += 1
    }
  }
  return { accountId }
}

loadEnvLocal()
const sb = createSupabaseClient()
const { teamId: cliTeamId } = parseCliArgs()
const { accountId: onlyAccountId } = parseExtraArgs()
const teamId = await resolveTeamId(sb, { cliTeamId })

const { data: projects, error: projErr } = await sb
  .from('automatisor_project')
  .select('project_id, name, status')
  .eq('team_id', teamId)
  .neq('status', 'archived')
if (projErr) throw new Error(projErr.message)

const projectIds = (projects || []).map((p) => p.project_id).filter(Boolean)
if (!projectIds.length) {
  console.log(`Team ${teamId}: no active projects.`)
  process.exit(0)
}

let paQuery = sb
  .from('automatisor_project_account')
  .select('project_id, account_id')
  .in('project_id', projectIds)
if (onlyAccountId) paQuery = paQuery.eq('account_id', onlyAccountId)

const { data: projectAccounts, error: paErr } = await paQuery
if (paErr) throw new Error(paErr.message)

const accountsByProject = new Map()
for (const row of projectAccounts || []) {
  if (!row.project_id || !row.account_id) continue
  if (!accountsByProject.has(row.project_id)) accountsByProject.set(row.project_id, new Set())
  accountsByProject.get(row.project_id).add(row.account_id)
}

let tcQuery = sb
  .from('automatisor_team_contact')
  .select('id, account_id')
  .eq('team_id', teamId)
if (onlyAccountId) tcQuery = tcQuery.eq('account_id', onlyAccountId)

const { data: teamContacts, error: tcErr } = await tcQuery
if (tcErr) throw new Error(tcErr.message)

const contactsByAccount = new Map()
for (const row of teamContacts || []) {
  if (!row.account_id || !row.id) continue
  if (!contactsByAccount.has(row.account_id)) contactsByAccount.set(row.account_id, [])
  contactsByAccount.get(row.account_id).push(row.id)
}

let totalUpserted = 0

for (const project of projects || []) {
  const accountIds = accountsByProject.get(project.project_id)
  if (!accountIds?.size) continue

  const rows = []
  const seen = new Set()
  for (const accountId of accountIds) {
    for (const teamContactId of contactsByAccount.get(accountId) || []) {
      const key = `${project.project_id}:${teamContactId}`
      if (seen.has(key)) continue
      seen.add(key)
      rows.push({
        project_id: project.project_id,
        team_id: teamId,
        account_id: accountId,
        team_contact_id: teamContactId,
      })
    }
  }

  if (!rows.length) {
    console.log(`  ${project.name || project.project_id}: no team contacts for cohort accounts`)
    continue
  }

  const { error: insErr } = await sb.from('automatisor_project_contact').upsert(rows, {
    onConflict: 'project_id,team_contact_id',
  })
  if (insErr) throw new Error(`${project.project_id}: ${insErr.message}`)

  totalUpserted += rows.length
  console.log(`  ${project.name || project.project_id}: upserted ${rows.length} project_contact row(s)`)
}

const { count: pcCount } = await sb
  .from('automatisor_project_contact')
  .select('*', { count: 'exact', head: true })
  .eq('team_id', teamId)

console.log(
  `\nTeam ${teamId}: ${teamContacts?.length || 0} team_contact(s), ${projectIds.length} project(s), ` +
    `${totalUpserted} upsert(s) this run, ${pcCount ?? '?'} total project_contact for team.`,
)

/**
 * Inspect accounts, contacts, and team links for a team.
 * Usage: node scripts/inspect-team-contacts.mjs --team-id <uuid>
 */
import { createSupabaseClient, loadEnvLocal, parseCliArgs, resolveTeamId } from './lib/scriptEnv.mjs'

loadEnvLocal()
const sb = createSupabaseClient()
const { teamId: cliTeamId } = parseCliArgs()
const teamId = await resolveTeamId(sb, { cliTeamId })

const { data: teamAccounts, error: taErr } = await sb
  .from('automatisor_team_account')
  .select('account_id, accounts(account_id, company_name, account_domain)')
  .eq('team_id', teamId)
if (taErr) throw taErr

console.log(`Team ${teamId}: ${teamAccounts?.length || 0} accounts\n`)

for (const row of teamAccounts || []) {
  const acct = row.accounts
  const accountId = row.account_id
  const { data: contacts } = await sb
    .from('contacts')
    .select('id, full_name, job_title, email, linkedin_url')
    .eq('account_id', accountId)

  const { data: teamContacts } = await sb
    .from('automatisor_team_contact')
    .select('id, contact_id')
    .eq('team_id', teamId)
    .eq('account_id', accountId)

  console.log(`--- ${acct?.company_name || accountId} (${accountId})`)
  console.log(`  contacts: ${contacts?.length || 0}, team_contact links: ${teamContacts?.length || 0}`)
  for (const c of contacts || []) {
    const linked = (teamContacts || []).some((t) => t.contact_id === c.id)
    console.log(`    ${linked ? '✓' : '✗'} ${c.full_name || '(no name)'} — ${c.job_title || 'no title'}`)
  }
}

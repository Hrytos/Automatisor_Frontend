/**
 * Re-extract account + site buying signals and insights for a team (force overwrite).
 * Uses the same runAccountSignalsAndInsights / runSiteSignalsAndInsights path as the app.
 *
 * Usage:
 *   node scripts/regenerate-team-signals.mjs
 *   node scripts/regenerate-team-signals.mjs --team-id <uuid>
 *   node scripts/regenerate-team-signals.mjs --dry-run
 *   node scripts/regenerate-team-signals.mjs --list-teams
 *   node scripts/regenerate-team-signals.mjs --team-id <uuid>
 */
import {
  createSupabaseClient,
  loadEnvLocal,
  parseCliArgs,
  printTeamPickList,
  resolveTeamId,
} from './lib/scriptEnv.mjs'

async function main() {
  loadEnvLocal()
  const { teamId: cliTeamId, listTeams } = parseCliArgs()
  const dryRun = process.argv.includes('--dry-run')
  const sb = createSupabaseClient()

  if (listTeams) {
    await printTeamPickList(sb)
    return
  }

  const teamId = await resolveTeamId(sb, { cliTeamId })

  if (dryRun) {
    const { data: accounts } = await sb
      .from('automatisor_team_account')
      .select('account_id')
      .eq('team_id', teamId)
    const { data: sites } = await sb.from('automatisor_team_site').select('site_id').eq('team_id', teamId)
    console.log(
      `Dry run — would regenerate signals+insights for team ${teamId}: ${accounts?.length || 0} account(s), ${sites?.length || 0} site(s)`,
    )
    return
  }

  const { regenerateAllTeamSignals } = await import('../frontend/src/services/researchPipeline.js')
  const result = await regenerateAllTeamSignals(teamId)
  if (result.skipped) {
    console.log('Skipped:', result.skipped)
    return
  }
  console.log('Account results:', result.accountResults?.length || 0)
  console.log('Site results:', result.siteResults?.length || 0)
  console.log('Done.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

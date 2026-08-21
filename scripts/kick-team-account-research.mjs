/**
 * Kick signal + fitment pipelines for one account on a team.
 * Sets sites with platform context to Running, then runs regenerate scripts.
 *
 * Usage:
 *   node scripts/kick-team-account-research.mjs --team-id <uuid> --account-id <uuid>
 */
import { spawn } from 'node:child_process'
import { createSupabaseClient, loadEnvLocal } from './lib/scriptEnv.mjs'

function parseArgs() {
  const args = process.argv.slice(2)
  let teamId = ''
  let accountId = ''
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--team-id' && args[i + 1]) {
      teamId = args[i + 1].trim()
      i += 1
    } else if (args[i] === '--account-id' && args[i + 1]) {
      accountId = args[i + 1].trim()
      i += 1
    }
  }
  return { teamId, accountId }
}

function isNonEmptyObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0
}

function runNodeScript(script, extraArgs = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...extraArgs], {
      stdio: 'inherit',
      cwd: process.cwd(),
    })
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`${script} exited with code ${code}`))
    })
  })
}

loadEnvLocal()
const sb = createSupabaseClient()
const { teamId, accountId } = parseArgs()

if (!teamId || !accountId) {
  console.error(
    'Usage: node scripts/kick-team-account-research.mjs --team-id <uuid> --account-id <uuid>',
  )
  process.exit(1)
}

const { data: sites } = await sb
  .from('automatisor_team_site')
  .select('site_id')
  .eq('team_id', teamId)
  .eq('account_id', accountId)

let setRunning = 0
for (const s of sites || []) {
  const { data: siteData } = await sb
    .from('automatisor_team_site_data')
    .select('automatisor_site_research ( site_level_context )')
    .eq('team_id', teamId)
    .eq('site_id', s.site_id)
    .maybeSingle()

  const base = Array.isArray(siteData?.automatisor_site_research)
    ? siteData.automatisor_site_research[0]
    : siteData?.automatisor_site_research

  if (!isNonEmptyObject(base?.site_level_context)) continue

  const { data: row } = await sb
    .from('account_sites')
    .select('metadata')
    .eq('site_id', s.site_id)
    .maybeSingle()

  const meta = row?.metadata && typeof row.metadata === 'object' ? row.metadata : {}
  if (meta.preAssessmentStatus === 'done') continue

  const { error } = await sb
    .from('account_sites')
    .update({
      metadata: { ...meta, preAssessmentStatus: 'running' },
    })
    .eq('site_id', s.site_id)
  if (error) throw error
  setRunning += 1
}

console.log(`Set ${setRunning} site(s) to Running (have platform site context).`)

console.log('Running signal extraction for team…')
await runNodeScript('scripts/regenerate-team-signals.mjs', ['--team-id', teamId])

console.log('Running fitment classification for team…')
await runNodeScript('scripts/regenerate-team-fitment.mjs', ['--team-id', teamId])

console.log('Done. Refresh Facilities in the app.')

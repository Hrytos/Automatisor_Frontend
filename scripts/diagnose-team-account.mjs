/**
 * Diagnose research pipeline readiness for team portfolio accounts.
 *
 * Usage:
 *   node scripts/diagnose-team-account.mjs --team-id <uuid> [--account-id <uuid>]
 */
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

function hasSignals(raw) {
  if (!raw || typeof raw !== 'object') return false
  if (Array.isArray(raw)) return raw.length > 0
  return Object.values(raw).some((v) => Array.isArray(v) && v.length > 0)
}

loadEnvLocal()
const sb = createSupabaseClient()
const { teamId, accountId } = parseArgs()

if (!teamId) {
  console.error('Usage: node scripts/diagnose-team-account.mjs --team-id <uuid> [--account-id <uuid>]')
  process.exit(1)
}

let accountQuery = sb
  .from('automatisor_team_account')
  .select('account_id, accounts ( company_name )')
  .eq('team_id', teamId)
if (accountId) accountQuery = accountQuery.eq('account_id', accountId)

const { data: teamAccounts, error: acctErr } = await accountQuery
if (acctErr) throw acctErr

const report = []

for (const link of teamAccounts || []) {
  const id = link.account_id
  const name = link.accounts?.company_name || id

  const { data: acctData } = await sb
    .from('automatisor_team_account_data')
    .select('id, account_level_signals, automatisor_account_research ( account_level_context )')
    .eq('team_id', teamId)
    .eq('account_id', id)
    .maybeSingle()

  const base = Array.isArray(acctData?.automatisor_account_research)
    ? acctData.automatisor_account_research[0]
    : acctData?.automatisor_account_research

  const { data: sites } = await sb
    .from('automatisor_team_site')
    .select('site_id')
    .eq('team_id', teamId)
    .eq('account_id', id)

  let sitesWithContext = 0
  let sitesWithSignals = 0
  let sitesRunning = 0
  let sitesDone = 0
  let sitesRequest = 0

  for (const s of sites || []) {
    const { data: siteData } = await sb
      .from('automatisor_team_site_data')
      .select('facility_level_signals, automatisor_site_research ( site_level_context )')
      .eq('team_id', teamId)
      .eq('site_id', s.site_id)
      .maybeSingle()

    const siteBase = Array.isArray(siteData?.automatisor_site_research)
      ? siteData.automatisor_site_research[0]
      : siteData?.automatisor_site_research

    if (isNonEmptyObject(siteBase?.site_level_context)) sitesWithContext += 1
    if (hasSignals(siteData?.facility_level_signals)) sitesWithSignals += 1

    const { data: metaRow } = await sb
      .from('account_sites')
      .select('metadata')
      .eq('site_id', s.site_id)
      .maybeSingle()
    const status = metaRow?.metadata?.preAssessmentStatus || ''
    if (status === 'running') sitesRunning += 1
    else if (status === 'done') sitesDone += 1
    else sitesRequest += 1
  }

  report.push({
    account: name,
    account_id: id,
    hasTeamAccountData: !!acctData,
    hasPlatformAccountContext: isNonEmptyObject(base?.account_level_context),
    hasAccountSignals: hasSignals(acctData?.account_level_signals),
    teamSites: (sites || []).length,
    sitesWithContext,
    sitesWithSignals,
    researchStatus: { request: sitesRequest, running: sitesRunning, done: sitesDone },
  })
}

console.log(JSON.stringify(report, null, 2))

/**
 * Verify team research migration before dropping automatisor_customer_sites.
 *
 * Usage:
 *   node scripts/verify-team-research-migration.mjs
 *   node scripts/verify-team-research-migration.mjs --team-id <uuid>
 */
import { createSupabaseClient, loadEnvLocal, parseCliArgs, resolveTeamId } from './lib/scriptEnv.mjs'

loadEnvLocal()

let sb
try {
  sb = createSupabaseClient()
} catch (err) {
  console.error(err.message)
  process.exit(1)
}

const { teamId: cliTeamId } = parseCliArgs()
let teamId
try {
  teamId = await resolveTeamId(sb, { cliTeamId })
} catch (err) {
  console.error(err.message)
  process.exit(1)
}

async function count(table) {
  const { count, error } = await sb.from(table).select('*', { count: 'exact', head: true })
  if (error) {
    if (/does not exist|relation/i.test(error.message)) return { ok: false, error: error.message }
    throw error
  }
  return { ok: true, count }
}

async function countWhere(table, filters = []) {
  let q = sb.from(table).select('*', { count: 'exact', head: true })
  for (const [col, val] of filters) {
    q = q.eq(col, val)
  }
  const { count, error } = await q
  if (error) throw error
  return count
}

const legacy = await count('automatisor_customer_sites')
const account = await count('automatisor_team_account_data')
const site = await count('automatisor_team_site_data')
const accountResearch = await count('automatisor_account_research')
const siteResearch = await count('automatisor_site_research')

console.log(`Team research migration check (team_id=${teamId})\n`)

if (!account.ok) {
  console.error('automatisor_team_account_data missing — run migrate_team_account_site_data.sql')
  console.error(account.error)
  process.exit(1)
}
if (!site.ok) {
  console.error('automatisor_team_site_data missing — run migrate_team_account_site_data.sql')
  console.error(site.error)
  process.exit(1)
}
if (!accountResearch.ok) {
  console.error('automatisor_account_research missing — run migrate_team_account_site_research.sql')
  console.error(accountResearch.error)
  process.exit(1)
}
if (!siteResearch.ok) {
  console.error('automatisor_site_research missing — run migrate_team_account_site_research.sql')
  console.error(siteResearch.error)
  process.exit(1)
}

const legacyExists = legacy.ok

const [
  { count: legacyTeamSites },
  newSites,
  newAccounts,
  newAccountResearch,
  newSiteResearch,
  accountMissingFk,
  siteMissingFk,
] = await Promise.all([
  legacyExists
    ? sb
        .from('automatisor_customer_sites')
        .select('*', { count: 'exact', head: true })
        .eq('team_id', teamId)
        .not('site_id', 'is', null)
    : Promise.resolve({ count: null }),
  countWhere('automatisor_team_site_data', [['team_id', teamId]]),
  countWhere('automatisor_team_account_data', [['team_id', teamId]]),
  count('automatisor_account_research').then((r) => r.count),
  count('automatisor_site_research').then((r) => r.count),
  sb
    .from('automatisor_team_account_data')
    .select('*', { count: 'exact', head: true })
    .eq('team_id', teamId)
    .is('account_research_id', null)
    .then(({ count }) => count),
  sb
    .from('automatisor_team_site_data')
    .select('*', { count: 'exact', head: true })
    .eq('team_id', teamId)
    .is('site_research_id', null)
    .then(({ count }) => count),
])

const report = {
  teamId,
  legacyTableExists: legacyExists,
  legacySiteRowsForTeam: legacyExists ? legacyTeamSites : null,
  accountResearchRows: newAccountResearch,
  siteResearchRows: newSiteResearch,
  teamSiteDataRows: newSites,
  teamAccountDataRows: newAccounts,
  accountDataMissingResearchFk: accountMissingFk,
  siteDataMissingResearchFk: siteMissingFk,
  researchSplitComplete: accountMissingFk === 0 && siteMissingFk === 0 && newAccountResearch > 0,
  readyToDropLegacy:
    legacyExists &&
    newSites >= (legacyTeamSites || 0) &&
    newAccounts > 0 &&
    accountMissingFk === 0 &&
    siteMissingFk === 0,
}

console.log(JSON.stringify(report, null, 2))

if (!report.researchSplitComplete) {
  console.warn('\nResearch split incomplete — run migrate_team_account_site_research.sql')
  process.exit(1)
}

if (!legacyExists) {
  console.log('\nLegacy automatisor_customer_sites already removed.')
  process.exit(0)
}

if (!report.readyToDropLegacy) {
  console.warn('\nNot ready to drop legacy table — site/account counts may be incomplete.')
  process.exit(1)
}

console.log('\nOK — safe to run supabase/migrate_drop_customer_sites.sql')

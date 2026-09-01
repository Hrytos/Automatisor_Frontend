/**
 * Link platform accounts + all their sites to a team portfolio.
 * Also ensures empty research rows (account/site data + research FKs).
 *
 * Usage:
 *   node scripts/add-team-portfolio.mjs --team-id <uuid> --account-id <uuid> [--account-id <uuid> ...]
 *   node scripts/add-team-portfolio.mjs --team-id <uuid> --account-id <uuid> --site-id <uuid> [--site-id <uuid> ...]
 *   node scripts/add-team-portfolio.mjs --team-id <uuid> --account-id <uuid> --kick
 *
 * --site-id  Only link these sites (must belong to a provided account). Omit to link every site on the account.
 * --kick     After linking, run signal + fitment extraction for sites with platform context.
 */
import { spawnSync } from 'node:child_process'
import { createSupabaseClient, loadEnvLocal } from './lib/scriptEnv.mjs'

function parseArgs() {
  const args = process.argv.slice(2)
  let teamId = ''
  const accountIds = []
  const siteIds = []
  let kick = false
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--team-id' && args[i + 1]) {
      teamId = args[i + 1].trim()
      i += 1
    } else if (args[i] === '--account-id' && args[i + 1]) {
      accountIds.push(args[i + 1].trim())
      i += 1
    } else if (args[i] === '--site-id' && args[i + 1]) {
      siteIds.push(args[i + 1].trim())
      i += 1
    } else if (args[i] === '--kick') {
      kick = true
    }
  }
  return { teamId, accountIds, siteIds, kick }
}

async function ensureTeamAccount(sb, teamId, accountId) {
  const { data: exists } = await sb
    .from('automatisor_team_account')
    .select('id')
    .eq('team_id', teamId)
    .eq('account_id', accountId)
    .maybeSingle()
  if (exists) return { added: false, id: exists.id }
  const { data, error } = await sb
    .from('automatisor_team_account')
    .insert({ team_id: teamId, account_id: accountId })
    .select('id')
    .single()
  if (error) throw error
  return { added: true, id: data.id }
}

async function ensureTeamSite(sb, teamId, accountId, siteId) {
  const { data: exists } = await sb
    .from('automatisor_team_site')
    .select('id')
    .eq('team_id', teamId)
    .eq('site_id', siteId)
    .maybeSingle()
  if (exists) return { added: false, id: exists.id }
  const { data, error } = await sb
    .from('automatisor_team_site')
    .insert({ team_id: teamId, account_id: accountId, site_id: siteId })
    .select('id')
    .single()
  if (error) throw error
  return { added: true, id: data.id }
}

async function ensureResearchRows(sb, teamId, accountId, siteId) {
  let { data: acctResearch } = await sb
    .from('automatisor_account_research')
    .select('id')
    .eq('account_id', accountId)
    .maybeSingle()
  if (!acctResearch) {
    const { data, error } = await sb
      .from('automatisor_account_research')
      .insert({ account_id: accountId })
      .select('id')
      .single()
    if (error) throw error
    acctResearch = data
  }

  let { data: acctData } = await sb
    .from('automatisor_team_account_data')
    .select('id, account_research_id')
    .eq('team_id', teamId)
    .eq('account_id', accountId)
    .maybeSingle()
  if (!acctData) {
    const { data, error } = await sb
      .from('automatisor_team_account_data')
      .insert({
        team_id: teamId,
        account_id: accountId,
        account_research_id: acctResearch.id,
      })
      .select('id')
      .single()
    if (error) throw error
  } else if (!acctData.account_research_id) {
    await sb
      .from('automatisor_team_account_data')
      .update({ account_research_id: acctResearch.id })
      .eq('id', acctData.id)
  }

  let { data: siteResearch } = await sb
    .from('automatisor_site_research')
    .select('id')
    .eq('site_id', siteId)
    .maybeSingle()
  if (!siteResearch) {
    const { data, error } = await sb
      .from('automatisor_site_research')
      .insert({ site_id: siteId, account_id: accountId })
      .select('id')
      .single()
    if (error) throw error
    siteResearch = data
  }

  let { data: siteData } = await sb
    .from('automatisor_team_site_data')
    .select('id, site_research_id')
    .eq('team_id', teamId)
    .eq('site_id', siteId)
    .maybeSingle()
  if (!siteData) {
    const { data, error } = await sb
      .from('automatisor_team_site_data')
      .insert({
        team_id: teamId,
        site_id: siteId,
        account_id: accountId,
        site_research_id: siteResearch.id,
      })
      .select('id')
      .single()
    if (error) throw error
  } else if (!siteData.site_research_id) {
    await sb
      .from('automatisor_team_site_data')
      .update({ site_research_id: siteResearch.id })
      .eq('id', siteData.id)
  }
}

loadEnvLocal()
const sb = createSupabaseClient()
const { teamId, accountIds, siteIds, kick } = parseArgs()

if (!teamId || !accountIds.length) {
  console.error(
    'Usage: node scripts/add-team-portfolio.mjs --team-id <uuid> --account-id <uuid> [--account-id <uuid> ...]',
  )
  process.exit(1)
}

const { data: team, error: teamErr } = await sb
  .from('automatisor_team')
  .select('team_id, name, org_id')
  .eq('team_id', teamId)
  .single()
if (teamErr) throw new Error(`Team lookup failed: ${teamErr.message}`)

const report = { team, accounts: [], sites: [] }

for (const accountId of accountIds) {
  const { data: account, error: acctErr } = await sb
    .from('accounts')
    .select('account_id, company_name, account_domain')
    .eq('account_id', accountId)
    .single()
  if (acctErr) throw new Error(`Account ${accountId} not found: ${acctErr.message}`)

  const acctResult = await ensureTeamAccount(sb, teamId, accountId)
  report.accounts.push({ ...account, ...acctResult })

  let siteQuery = sb
    .from('account_sites')
    .select('site_id, account_id, full_address')
    .eq('account_id', accountId)
  if (siteIds.length) siteQuery = siteQuery.in('site_id', siteIds)
  const { data: sites, error: siteErr } = await siteQuery
  if (siteErr) throw siteErr

  if (siteIds.length) {
    const found = new Set((sites || []).map((s) => s.site_id))
    const missing = siteIds.filter((id) => !found.has(id))
    if (missing.length) {
      throw new Error(`Sites not on account ${accountId}: ${missing.join(', ')}`)
    }
  }

  for (const site of sites || []) {
    const siteResult = await ensureTeamSite(sb, teamId, accountId, site.site_id)
    await ensureResearchRows(sb, teamId, accountId, site.site_id)
    report.sites.push({
      site_id: site.site_id,
      address: site.full_address,
      account_id: accountId,
      ...siteResult,
    })
  }
}

const [{ count: acctTotal }, { count: siteTotal }] = await Promise.all([
  sb.from('automatisor_team_account').select('*', { count: 'exact', head: true }).eq('team_id', teamId),
  sb.from('automatisor_team_site').select('*', { count: 'exact', head: true }).eq('team_id', teamId),
])
report.totals = { teamAccounts: acctTotal, teamSites: siteTotal }

console.log(JSON.stringify(report, null, 2))

if (kick && accountIds.length) {
  console.log('\n--kick: extracting signals + fitment for linked accounts…')
  for (const accountId of accountIds) {
    const result = spawnSync(
      process.execPath,
      ['scripts/kick-team-account-research.mjs', '--team-id', teamId, '--account-id', accountId],
      { stdio: 'inherit', cwd: process.cwd() },
    )
    if (result.status !== 0) {
      console.error(`kick failed for account ${accountId}`)
    }
  }
}

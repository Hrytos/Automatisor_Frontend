/**
 * Fixed onboarding test corpus — 3 sites across 2 accounts on one team.
 */

import { createClient } from '@supabase/supabase-js'
import { flattenContextColumn } from '../../src/lib/icpFlatten.js'

export const TEST_TEAM_ID = 'aaad9ad0-2804-4a18-bf49-27a49e647853'

export const TEST_ACCOUNT_IDS = [
  'e68c4248-ee65-48e2-ac20-221aefd5bd1a',
  'a44a399c-e27f-48ab-b47f-d3dfb09637a6',
]

export const TEST_SITE_IDS = [
  '779ae75c-49d5-4845-b011-6f8f24293d39',
  'fd1a7e7b-fa3c-4fa6-ad04-885e5c4e93e1',
  'a6eeddb5-2dfa-4587-a98b-e8e6a89040b1',
]

function supabaseClient() {
  const url = process.env.VITE_SUPABASE_URL
  const key = process.env.VITE_SUPABASE_ANON_KEY
  if (!url || !key) {
    throw new Error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY — add repo .env.local')
  }
  return createClient(url, key)
}

function factsFrom(column) {
  const out = []
  for (const fact of flattenContextColumn(column)) {
    const text = String(fact.description || '').trim()
    if (!text) continue
    out.push({ section: fact.section, label: fact.label, text })
  }
  return out
}

function siteAddressFromContext(column) {
  for (const fact of flattenContextColumn(column)) {
    if (/target facility address/i.test(fact.label || '')) {
      return String(fact.value || fact.description || '').trim()
    }
  }
  for (const fact of flattenContextColumn(column)) {
    if (/facility address/i.test(fact.label || '')) {
      return String(fact.value || fact.description || '').trim()
    }
  }
  return ''
}

function accountLabelFromFacts(facts, accountId) {
  const identity = facts.find((fact) => /company|account|organization/i.test(fact.label || ''))
  return identity?.text?.slice(0, 80) || `Account ${accountId.slice(0, 8)}`
}

/**
 * Load the onboarding test corpus — same shape icpPipeline.loadTeamCorpus() returns.
 */
export async function loadTestCorpus() {
  const sb = supabaseClient()

  const { data: links, error: linkErr } = await sb
    .from('automatisor_team_site')
    .select('account_id, site_id')
    .eq('team_id', TEST_TEAM_ID)
    .in('site_id', TEST_SITE_IDS)
  if (linkErr) throw new Error(`Failed to load team sites: ${linkErr.message}`)
  if (!links?.length) throw new Error('No test sites linked to the onboarding team.')

  const siteIds = [...new Set(links.map((row) => row.site_id))]
  const accountIds = [...new Set(links.map((row) => row.account_id))]

  const { data: siteRows, error: siteErr } = await sb
    .from('automatisor_site_research')
    .select('site_id, account_id, site_level_context')
    .in('site_id', siteIds)
  if (siteErr) throw new Error(`Failed to load site research: ${siteErr.message}`)

  const { data: acctRows, error: acctErr } = await sb
    .from('automatisor_account_research')
    .select('account_id, account_level_context')
    .in('account_id', accountIds)
  if (acctErr) throw new Error(`Failed to load account research: ${acctErr.message}`)

  const siteById = new Map((siteRows || []).map((row) => [row.site_id, row]))
  const acctById = new Map((acctRows || []).map((row) => [row.account_id, row]))

  const accounts = []
  const sites = []

  for (const accountId of accountIds) {
    const acctResearch = acctById.get(accountId)
    const accountFacts = factsFrom(acctResearch?.account_level_context)
    const accountName = accountLabelFromFacts(accountFacts, accountId)
    const accountSites = []

    for (const link of links.filter((row) => row.account_id === accountId)) {
      const siteResearch = siteById.get(link.site_id)
      const siteFacts = factsFrom(siteResearch?.site_level_context)
      if (!siteFacts.length) continue

      const address = siteAddressFromContext(siteResearch?.site_level_context) || link.site_id
      const site = {
        siteId: link.site_id,
        accountId,
        address,
        accountName,
        facts: siteFacts,
        account: { id: accountId, name: accountName, facilities: [] },
      }
      accountSites.push(site)
      sites.push(site)
    }

    if (!accountSites.length) continue
    for (const site of accountSites) {
      site.account.facilities.push({ key: site.siteId, address: site.address })
    }
    accounts.push({
      accountId,
      name: accountName,
      facts: accountFacts,
      sites: accountSites,
      portfolio: { id: accountId, name: accountName, facilities: accountSites.map((s) => ({ key: s.siteId, address: s.address })) },
    })
  }

  if (!sites.length) {
    throw new Error('Test sites have no scorable site-level research yet.')
  }

  return {
    teamId: TEST_TEAM_ID,
    accounts,
    sites,
    stats: {
      accounts: accounts.length,
      sites: sites.length,
      siteIds: sites.map((row) => row.siteId),
    },
  }
}

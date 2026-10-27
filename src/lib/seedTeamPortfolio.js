import { supabase } from './supabaseClient.js'
import { selectAll } from './supabasePages.js'
import defaultPortfolio from '../config/defaultApprovalPortfolio.json' with { type: 'json' }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DEFAULT_DEPARTMENT = 'Others'
const DEFAULT_SENIORITY = 'Execution'
const DEFAULT_CONTACT_META = { isTarget: false, cohorts: 0 }

function readDeptSenFromContact(contact) {
  const meta = contact?.metadata && typeof contact.metadata === 'object' ? contact.metadata : {}
  return {
    department:
      String(contact?.department || meta.department || DEFAULT_DEPARTMENT).trim() ||
      DEFAULT_DEPARTMENT,
    seniority:
      String(contact?.seniority || meta.seniority || DEFAULT_SENIORITY).trim() || DEFAULT_SENIORITY,
  }
}

function assertUuid(value, label) {
  const id = String(value || '').trim()
  if (!UUID_RE.test(id)) throw new Error(`Invalid ${label}: ${value}`)
  return id
}

export function normalizePortfolioConfig(config) {
  const accounts = Array.isArray(config?.accounts) ? config.accounts : []
  if (!accounts.length) throw new Error('Default portfolio config has no accounts.')

  return accounts.map((entry, index) => {
    const accountId = assertUuid(entry?.accountId, `accounts[${index}].accountId`)
    const siteIds = (Array.isArray(entry?.siteIds) ? entry.siteIds : []).map((siteId, siteIndex) =>
      assertUuid(siteId, `accounts[${index}].siteIds[${siteIndex}]`),
    )
    if (!siteIds.length) {
      throw new Error(`Default portfolio account ${accountId} has no siteIds.`)
    }
    return { accountId, siteIds }
  })
}

export function getDefaultApprovalPortfolio() {
  return normalizePortfolioConfig(defaultPortfolio)
}

async function ensureTeamAccount(teamId, accountId) {
  const { data: exists, error: findErr } = await supabase
    .from('automatisor_team_account')
    .select('id')
    .eq('team_id', teamId)
    .eq('account_id', accountId)
    .maybeSingle()
  if (findErr) throw new Error(`Failed to check team account: ${findErr.message}`)
  if (exists) return

  const { error } = await supabase.from('automatisor_team_account').insert({
    team_id: teamId,
    account_id: accountId,
  })
  if (error) throw new Error(`Failed to link account ${accountId}: ${error.message}`)
}

function isDuplicateContactLink(error) {
  const detail = `${error?.code || ''} ${error?.message || ''}`
  return error?.code === '23505' || /duplicate key/i.test(detail)
}

/** Link platform contacts for an account to the team People portfolio. */
export async function linkTeamContactsForAccount(teamId, accountId) {
  let contacts
  let existingLinks
  try {
    ;[contacts, existingLinks] = await Promise.all([
      selectAll(
        () =>
          supabase
            .from('contacts')
            .select('id, account_id, department, seniority, metadata')
            .eq('account_id', accountId),
        { orderColumn: 'id' },
      ),
      selectAll(
        () => supabase.from('automatisor_team_contact').select('contact_id').eq('team_id', teamId),
        { orderColumn: 'id' },
      ),
    ])
  } catch (error) {
    throw new Error(`Failed to load contacts for ${accountId}: ${error.message}`)
  }
  if (!contacts.length) return

  const linkedContacts = new Set(existingLinks.map((row) => row.contact_id))

  for (const contact of contacts) {
    if (linkedContacts.has(contact.id)) continue

    const { department, seniority } = readDeptSenFromContact(contact)
    const { error } = await supabase.from('automatisor_team_contact').upsert(
      {
        team_id: teamId,
        account_id: accountId,
        contact_id: contact.id,
        department,
        seniority,
        metadata: DEFAULT_CONTACT_META,
      },
      { onConflict: 'team_id,contact_id', ignoreDuplicates: true },
    )
    if (error && !isDuplicateContactLink(error)) {
      throw new Error(`Failed to link contact ${contact.id} for ${accountId}: ${error.message}`)
    }
    linkedContacts.add(contact.id)
  }
}

const contactSyncByTeam = new Map()

/**
 * One pass over accounts already on the team. Finished research never re-enters
 * the pipeline, so this is what attaches contacts that arrived after the add click.
 * Repeated calls in the same session share one run. Already-linked people are skipped.
 */
export function syncTeamAccountContacts(teamId) {
  const tid = String(teamId || '').trim()
  if (!tid) return Promise.resolve()
  const existing = contactSyncByTeam.get(tid)
  if (existing) return existing

  const pending = (async () => {
    let data
    try {
      data = await selectAll(
        () => supabase.from('automatisor_team_account').select('account_id').eq('team_id', tid),
        { orderColumn: 'id' },
      )
    } catch (error) {
      throw new Error(`Failed to load team accounts for contact sync: ${error.message}`)
    }
    for (const row of data) {
      if (!row.account_id) continue
      await linkTeamContactsForAccount(tid, row.account_id)
    }
  })().catch((err) => {
    contactSyncByTeam.delete(tid)
    throw err
  })

  contactSyncByTeam.set(tid, pending)
  return pending
}

async function ensureTeamSite(teamId, accountId, siteId) {
  const { data: exists, error: findErr } = await supabase
    .from('automatisor_team_site')
    .select('id')
    .eq('team_id', teamId)
    .eq('site_id', siteId)
    .maybeSingle()
  if (findErr) throw new Error(`Failed to check team site: ${findErr.message}`)
  if (exists) return

  const { error } = await supabase.from('automatisor_team_site').insert({
    team_id: teamId,
    account_id: accountId,
    site_id: siteId,
  })
  if (error) throw new Error(`Failed to link site ${siteId}: ${error.message}`)
}

/** Platform + team research shells only — no signals or fitment. */
async function ensureResearchRows(teamId, accountId, siteId) {
  let { data: acctResearch, error: acctResearchErr } = await supabase
    .from('automatisor_account_research')
    .select('id')
    .eq('account_id', accountId)
    .maybeSingle()
  if (acctResearchErr) throw new Error(`Failed to load account research: ${acctResearchErr.message}`)
  if (!acctResearch) {
    const { data, error } = await supabase
      .from('automatisor_account_research')
      .insert({ account_id: accountId })
      .select('id')
      .single()
    if (error) throw new Error(`Failed to create account research: ${error.message}`)
    acctResearch = data
  }

  let { data: acctData, error: acctDataErr } = await supabase
    .from('automatisor_team_account_data')
    .select('id, account_research_id')
    .eq('team_id', teamId)
    .eq('account_id', accountId)
    .maybeSingle()
  if (acctDataErr) throw new Error(`Failed to load team account data: ${acctDataErr.message}`)
  if (!acctData) {
    const { error } = await supabase.from('automatisor_team_account_data').insert({
      team_id: teamId,
      account_id: accountId,
      account_research_id: acctResearch.id,
      account_level_signals: {},
      account_level_insights: {},
    })
    if (error) throw new Error(`Failed to create team account data: ${error.message}`)
  } else if (!acctData.account_research_id) {
    const { error } = await supabase
      .from('automatisor_team_account_data')
      .update({ account_research_id: acctResearch.id })
      .eq('id', acctData.id)
    if (error) throw new Error(`Failed to update team account data: ${error.message}`)
  }

  let { data: siteResearch, error: siteResearchErr } = await supabase
    .from('automatisor_site_research')
    .select('id')
    .eq('site_id', siteId)
    .maybeSingle()
  if (siteResearchErr) throw new Error(`Failed to load site research: ${siteResearchErr.message}`)
  if (!siteResearch) {
    const { data, error } = await supabase
      .from('automatisor_site_research')
      .insert({ site_id: siteId, account_id: accountId })
      .select('id')
      .single()
    if (error) throw new Error(`Failed to create site research: ${error.message}`)
    siteResearch = data
  }

  let { data: siteData, error: siteDataErr } = await supabase
    .from('automatisor_team_site_data')
    .select('id, site_research_id')
    .eq('team_id', teamId)
    .eq('site_id', siteId)
    .maybeSingle()
  if (siteDataErr) throw new Error(`Failed to load team site data: ${siteDataErr.message}`)
  if (!siteData) {
    const { error } = await supabase.from('automatisor_team_site_data').insert({
      team_id: teamId,
      site_id: siteId,
      account_id: accountId,
      site_research_id: siteResearch.id,
      facility_level_signals: {},
      facility_level_insights: {},
      solution_fit: null,
    })
    if (error) throw new Error(`Failed to create team site data: ${error.message}`)
  } else if (!siteData.site_research_id) {
    const { error } = await supabase
      .from('automatisor_team_site_data')
      .update({ site_research_id: siteResearch.id })
      .eq('id', siteData.id)
    if (error) throw new Error(`Failed to update team site data: ${error.message}`)
  }
}

/**
 * Link platform accounts/sites/contacts to a team and ensure empty research rows.
 * Does not extract signals or fitment — those follow the team solution later.
 */
export async function seedTeamPortfolio(teamId, portfolio = getDefaultApprovalPortfolio()) {
  const tid = assertUuid(teamId, 'teamId')
  const entries = normalizePortfolioConfig({ accounts: portfolio })

  for (const { accountId, siteIds } of entries) {
    const { data: account, error: acctErr } = await supabase
      .from('accounts')
      .select('account_id')
      .eq('account_id', accountId)
      .maybeSingle()
    if (acctErr) throw new Error(`Failed to look up account ${accountId}: ${acctErr.message}`)
    if (!account) throw new Error(`Platform account not found: ${accountId}`)

    await ensureTeamAccount(tid, accountId)
    await linkTeamContactsForAccount(tid, accountId)

    let sites
    try {
      sites = await selectAll(
        () =>
          supabase
            .from('account_sites')
            .select('site_id, account_id')
            .eq('account_id', accountId)
            .in('site_id', siteIds),
        { orderColumn: 'site_id' },
      )
    } catch (siteErr) {
      throw new Error(`Failed to look up sites for ${accountId}: ${siteErr.message}`)
    }

    const found = new Set((sites || []).map((row) => row.site_id))
    const missing = siteIds.filter((id) => !found.has(id))
    if (missing.length) {
      throw new Error(`Sites not on account ${accountId}: ${missing.join(', ')}`)
    }

    for (const siteId of siteIds) {
      await ensureTeamSite(tid, accountId, siteId)
      await ensureResearchRows(tid, accountId, siteId)
    }
  }
}

/** Remove a newly created team if approval seeding failed mid-flight. */
export async function rollbackNewTeam(teamId, userId) {
  const tid = String(teamId || '').trim()
  if (!tid) return

  await supabase.from('automatisor_team_site_data').delete().eq('team_id', tid)
  await supabase.from('automatisor_team_account_data').delete().eq('team_id', tid)
  await supabase.from('automatisor_team_contact').delete().eq('team_id', tid)
  await supabase.from('automatisor_team_site').delete().eq('team_id', tid)
  await supabase.from('automatisor_team_account').delete().eq('team_id', tid)
  if (userId) {
    await supabase.from('automatisor_team_member').delete().eq('team_id', tid).eq('user_id', userId)
  } else {
    await supabase.from('automatisor_team_member').delete().eq('team_id', tid)
  }
  await supabase.from('automatisor_team').delete().eq('team_id', tid)
}

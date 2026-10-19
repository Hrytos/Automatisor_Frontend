import { supabase } from '../lib/supabaseClient.js'
import { clearProcessingEligibilityCache, isAccountProcessingEligible } from '../plans/processingEligibility.js'
import { normalizeDomain, resolveAccountCompanyName } from '../utils/domain.js'

/** Fill an empty domain, or replace a full URL with the same host. Leave a different host alone. */
function domainToStore(stored, normalized) {
  if (!normalized) return null
  const current = normalizeDomain(stored)
  if (!current || current === normalized) return normalized
  return null
}

/** Team portfolio accounts (Accounts page + default list). */
export async function listAccounts() {
  const { listTeamAccounts } = await import('./portfolio.js')
  return listTeamAccounts()
}

/** Project cohort accounts (Prospect open-cohort table). */
export async function listAccountsForProject(projectId) {
  const { listProjectAccounts } = await import('./portfolio.js')
  return listProjectAccounts(projectId)
}

/**
 * Add accounts into the team portfolio (and project if projectId provided).
 * rows: [{ name, domain }] — when domain is set, company_name is derived from domain.
 */
export async function addAccounts(rows, { projectId, notify = true } = {}) {
  const { getTeamId } = await import('../lib/teamId.js')
  const teamId = await getTeamId()
  const created = []
  const linkedAccountIds = []

  for (const r of rows || []) {
    const domain = normalizeDomain(r.domain) || null
    const name = resolveAccountCompanyName({ name: r.name, domain })
    if (!name) continue

    let accountId = null
    let storedDomain = null
    let storedCompanyName = null
    if (domain) {
      const { data: existing } = await supabase
        .from('accounts')
        .select('account_id, account_domain, company_name')
        .ilike('account_domain', `%${domain}%`)
        .limit(20)
      const match = (existing || []).find((row) => normalizeDomain(row.account_domain) === domain)
      if (match) {
        accountId = match.account_id
        storedDomain = match.account_domain
        storedCompanyName = match.company_name
      }
    }
    if (!accountId && !domain) {
      const { data: byName } = await supabase
        .from('accounts')
        .select('account_id, account_domain, company_name')
        .ilike('company_name', name)
        .limit(1)
      if (byName?.[0]) {
        accountId = byName[0].account_id
        storedDomain = byName[0].account_domain
        storedCompanyName = byName[0].company_name
      }
    }
    if (!accountId) {
      const { data: inserted, error: insErr } = await supabase
        .from('accounts')
        .insert({ company_name: name, account_domain: domain })
        .select('account_id')
        .single()
      if (insErr) throw insErr
      accountId = inserted.account_id
    } else {
      const patch = {}
      const nextDomain = domainToStore(storedDomain, domain)
      if (nextDomain && String(storedDomain || '').trim().toLowerCase() !== nextDomain) {
        patch.account_domain = nextDomain
      }
      if (domain && !String(storedCompanyName || '').trim()) {
        patch.company_name = name
      }
      if (Object.keys(patch).length) {
        const { error: patchErr } = await supabase
          .from('accounts')
          .update(patch)
          .eq('account_id', accountId)
        if (patchErr) throw patchErr
      }
    }

    const { data: existingLink, error: linkReadErr } = await supabase
      .from('automatisor_team_account')
      .select('account_id')
      .eq('team_id', teamId)
      .eq('account_id', accountId)
      .maybeSingle()
    if (linkReadErr) throw linkReadErr
    const isNewLink = !existingLink

    await supabase.from('automatisor_team_account').upsert(
      { team_id: teamId, account_id: accountId },
      { onConflict: 'team_id,account_id' },
    )
    if (notify && isNewLink) {
      const { notifyResearchRequest } = await import('../lib/researchNotify.js')
      await notifyResearchRequest({ accountId })
    }
    try {
      const { linkTeamContactsForAccount } = await import('../lib/seedTeamPortfolio.js')
      await linkTeamContactsForAccount(teamId, accountId)
    } catch (err) {
      console.warn('[accounts] Failed to link contacts for account', accountId, err)
    }
    if (projectId) {
      await supabase.from('automatisor_project_account').upsert(
        { project_id: projectId, team_id: teamId, account_id: accountId },
        { onConflict: 'project_id,account_id' },
      )
      linkedAccountIds.push(accountId)
    }
    created.push({ id: accountId, account_name: name, account_domain: domain })

    const { ensureTeamAccountResearchRow } = await import('./teamResearch.js')
    const { processAccountPipeline } = await import('../services/researchPipeline.js')
    clearProcessingEligibilityCache()
    try {
      await ensureTeamAccountResearchRow(accountId, teamId)
      const eligible = await isAccountProcessingEligible(accountId, { teamId, refresh: true })
      if (eligible) {
        processAccountPipeline(accountId).catch((err) =>
          console.error('[accounts] Account pipeline failed after add', err),
        )
      }
    } catch (err) {
      console.warn('[accounts] Failed to start account research pipeline', err)
    }
  }

  return created
}

/** Link existing team portfolio accounts into a project cohort. */
export async function addAccountsToProject(projectId, accountIds) {
  if (!projectId || !accountIds?.length) return
  const { getTeamId } = await import('../lib/teamId.js')
  const { getTeamPlanContext } = await import('../plans/index.js')
  const { assertCampaignAccountLinksAllowed } = await import('../features/prospect/planCampaign.js')
  const teamId = await getTeamId()
  const uniqueIds = [...new Set((accountIds || []).map((id) => String(id || '').trim()).filter(Boolean))]
  if (!uniqueIds.length) return

  const { data: existingRows, error: countErr } = await supabase
    .from('automatisor_project_account')
    .select('account_id')
    .eq('project_id', projectId)
  if (countErr) throw new Error(`Failed to check campaign accounts: ${countErr.message}`)

  const existingIds = new Set((existingRows || []).map((row) => row.account_id).filter(Boolean))
  const toAdd = uniqueIds.filter((id) => !existingIds.has(id))
  const plan = await getTeamPlanContext(teamId)
  if (toAdd.length) {
    assertCampaignAccountLinksAllowed(plan, { currentLinked: existingIds.size, addCount: toAdd.length })
  }

  for (const accountId of uniqueIds) {
    const id = String(accountId || '').trim()
    if (!id) continue
    await supabase.from('automatisor_project_account').upsert(
      { project_id: projectId, team_id: teamId, account_id: id },
      { onConflict: 'project_id,account_id' },
    )
  }
}

function asMeta(raw) {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
}

/** Pause flag on existing accounts.metadata (join tables stay id-only). */
export async function setAccountPaused(id, paused) {
  const { data, error } = await supabase
    .from('accounts')
    .select('metadata')
    .eq('account_id', id)
    .maybeSingle()
  if (error) throw error
  const metadata = { ...asMeta(data?.metadata), paused: !!paused }
  const { error: updateError } = await supabase.from('accounts').update({ metadata }).eq('account_id', id)
  if (updateError) throw updateError
}

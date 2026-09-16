import { supabase } from '../lib/supabaseClient.js'
import { clearProcessingEligibilityCache, isAccountProcessingEligible } from '../plans/processingEligibility.js'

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
 * rows: [{ name, domain }]
 */
export async function addAccounts(rows, { projectId } = {}) {
  const { getTeamId } = await import('../lib/teamId.js')
  const teamId = await getTeamId()
  const created = []

  for (const r of rows || []) {
    const name = String(r.name || '').trim()
    if (!name) continue
    const domain = r.domain || null

    let accountId = null
    if (domain) {
      const { data: existing } = await supabase
        .from('accounts')
        .select('account_id')
        .ilike('account_domain', `%${String(domain).replace(/^www\./i, '')}%`)
        .limit(1)
      accountId = existing?.[0]?.account_id || null
    }
    if (!accountId) {
      const { data: byName } = await supabase
        .from('accounts')
        .select('account_id')
        .ilike('company_name', name)
        .limit(1)
      accountId = byName?.[0]?.account_id || null
    }
    if (!accountId) {
      const { data: inserted, error: insErr } = await supabase
        .from('accounts')
        .insert({ company_name: name, account_domain: domain })
        .select('account_id')
        .single()
      if (insErr) throw insErr
      accountId = inserted.account_id
    }

    await supabase.from('automatisor_team_account').upsert(
      { team_id: teamId, account_id: accountId },
      { onConflict: 'team_id,account_id' },
    )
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
      await linkTargetedPeopleToProject(teamId, projectId, accountId)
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
  const teamId = await getTeamId()
  for (const accountId of accountIds) {
    const id = String(accountId || '').trim()
    if (!id) continue
    await supabase.from('automatisor_project_account').upsert(
      { project_id: projectId, team_id: teamId, account_id: id },
      { onConflict: 'project_id,account_id' },
    )
    await linkTargetedPeopleToProject(teamId, projectId, id)
  }
}

async function linkTargetedPeopleToProject(teamId, projectId, accountId) {
  const { data: teamPeople, error } = await supabase
    .from('automatisor_team_contact')
    .select('id, metadata')
    .eq('team_id', teamId)
    .eq('account_id', accountId)
  if (error) throw new Error(`Failed to load team contacts: ${error.message}`)

  const targeted = (teamPeople || []).filter((row) => {
    const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {}
    return !!meta.isTarget
  })

  for (const person of targeted) {
    const { data: exists, error: findErr } = await supabase
      .from('automatisor_project_contact')
      .select('id')
      .eq('project_id', projectId)
      .eq('team_contact_id', person.id)
      .maybeSingle()
    if (findErr) throw new Error(`Failed to look up project contact: ${findErr.message}`)
    if (exists) continue

    const { error: insErr } = await supabase.from('automatisor_project_contact').insert({
      project_id: projectId,
      team_id: teamId,
      account_id: accountId,
      team_contact_id: person.id,
    })
    if (insErr) throw new Error(`Failed to add project contact: ${insErr.message}`)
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

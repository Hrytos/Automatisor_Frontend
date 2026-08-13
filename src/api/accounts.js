import { supabase } from '../lib/supabaseClient.js'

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
    if (projectId) {
      await supabase.from('automatisor_project_account').upsert(
        { project_id: projectId, team_id: teamId, account_id: accountId },
        { onConflict: 'project_id,account_id' },
      )
    }
    created.push({ id: accountId, account_name: name, account_domain: domain })
  }
  return created
}

/** Workflow UI helpers — campaign owns goal/sequence now; keep as soft no-ops. */
export async function setAccountPaused(_id, _paused) {
  return
}

export async function setAccountGoal(_id, _goal) {
  return
}

export async function setSequenceSelection(_id, _sequenceSelection) {
  return
}

export async function setActiveState(_id, _activeState) {
  return
}

/** Legacy no-op — messaging/sequence now live on automatisor_campaign. */
export async function clearAllMessagingAndSequences() {
  return
}

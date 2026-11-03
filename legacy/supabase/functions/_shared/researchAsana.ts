// @ts-nocheck
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

export function isResearchAsanaConfigured() {
  return Boolean(
    Deno.env.get('ASANA_ACCESS_TOKEN')?.trim() && Deno.env.get('ASANA_PROJECT_GID')?.trim(),
  )
}

function taskUrl(taskGid: string) {
  const projectGid = Deno.env.get('ASANA_PROJECT_GID')?.trim()
  return `https://app.asana.com/0/${projectGid}/${taskGid}`
}

async function asanaApi(path: string, body?: Record<string, unknown>) {
  const token = Deno.env.get('ASANA_ACCESS_TOKEN')?.trim()
  if (!token) throw new Error('ASANA_ACCESS_TOKEN is not configured.')
  const res = await fetch(`https://app.asana.com/api/1.0${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ data: body }),
  })
  const payload = await res.json().catch(() => ({}))
  if (!res.ok) {
    const message = Array.isArray(payload?.errors)
      ? payload.errors.map((error) => error.message).filter(Boolean).join('; ')
      : ''
    throw new Error(message || `Asana request failed (${res.status})`)
  }
  return payload.data
}

function notes(lines: Array<[string, string]>) {
  return lines.map(([label, value]) => `${label}: ${value || '—'}`).join('\n')
}

async function loadAsanaLinks(admin: SupabaseClient, teamId: string, accountId: string, siteId: string | null) {
  const [accountLink, siteLink, account, team, site] = await Promise.all([
    admin
      .from('automatisor_team_account')
      .select('account_id, asana_task_gid')
      .eq('team_id', teamId)
      .eq('account_id', accountId)
      .maybeSingle(),
    siteId
      ? admin
          .from('automatisor_team_site')
          .select('site_id, asana_task_gid')
          .eq('team_id', teamId)
          .eq('site_id', siteId)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    admin.from('accounts').select('company_name, account_domain').eq('account_id', accountId).maybeSingle(),
    admin.from('automatisor_team').select('name').eq('team_id', teamId).maybeSingle(),
    siteId
      ? admin.from('account_sites').select('full_address').eq('site_id', siteId).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ])

  const columnMissing = [accountLink.error, siteLink.error].some((error) =>
    /asana_task_gid/i.test(error?.message || ''),
  )
  if (columnMissing) return { migrationRequired: true }
  if (accountLink.error) throw new Error(accountLink.error.message)
  if (siteLink.error) throw new Error(siteLink.error.message)

  return {
    accountLink: accountLink.data,
    siteLink: siteLink.data,
    accountName: account.data?.company_name || 'Account',
    domain: account.data?.account_domain || '—',
    teamName: team.data?.name || teamId,
    address: site.data?.full_address || '—',
  }
}

async function saveTaskGid(admin: SupabaseClient, table: string, teamId: string, idColumn: string, id: string, gid: string) {
  const { error } = await admin.from(table).update({ asana_task_gid: gid }).eq('team_id', teamId).eq(idColumn, id)
  if (error) console.warn(`[research-asana] Failed to save ${table} task id:`, error.message)
}

/**
 * Account task on the research project, with each site as a subtask.
 * Ids are written in the task notes because this workspace cannot use custom fields.
 * A failure here must not stop Slack.
 */
export async function syncResearchAsana(
  admin: SupabaseClient,
  {
    teamId,
    accountId,
    siteId = null,
    requester = '—',
  }: {
    teamId: string
    accountId: string
    siteId?: string | null
    requester?: string
  },
) {
  if (!isResearchAsanaConfigured()) return { skipped: true, reason: 'asana_not_configured' }

  const context = await loadAsanaLinks(admin, teamId, accountId, siteId)
  if (context.migrationRequired) return { skipped: true, reason: 'migration_required' }
  if (!context.accountLink) return { skipped: true, reason: 'account_not_linked' }
  if (siteId && !context.siteLink) return { skipped: true, reason: 'site_not_linked' }

  const projectGid = Deno.env.get('ASANA_PROJECT_GID').trim()
  let accountTaskGid = context.accountLink.asana_task_gid || null
  let createdAccount = false

  if (!accountTaskGid) {
    const task = await asanaApi('/tasks', {
      name: `Account: ${context.accountName}`,
      notes: notes([
        ['Account ID', accountId],
        ['Domain', context.domain],
        ['Team', context.teamName],
        ['Requested by', requester],
      ]),
      projects: [projectGid],
    })
    accountTaskGid = task.gid
    createdAccount = true
    await saveTaskGid(admin, 'automatisor_team_account', teamId, 'account_id', accountId, accountTaskGid)
  }

  if (!siteId) {
    if (!createdAccount) return { skipped: true, reason: 'already_created', url: taskUrl(accountTaskGid) }
    return { ok: true, url: taskUrl(accountTaskGid), taskGid: accountTaskGid }
  }

  if (context.siteLink?.asana_task_gid) {
    return { skipped: true, reason: 'already_created', url: taskUrl(context.siteLink.asana_task_gid) }
  }

  const subtask = await asanaApi(`/tasks/${accountTaskGid}/subtasks`, {
    name: `Site: ${context.address}`,
    notes: notes([
      ['Site ID', siteId],
      ['Account ID', accountId],
      ['Account', context.accountName],
      ['Address', context.address],
      ['Team', context.teamName],
      ['Requested by', requester],
    ]),
  })
  await saveTaskGid(admin, 'automatisor_team_site', teamId, 'site_id', siteId, subtask.gid)

  return {
    ok: true,
    url: taskUrl(subtask.gid),
    taskGid: subtask.gid,
    accountTaskGid,
    createdAccount,
  }
}

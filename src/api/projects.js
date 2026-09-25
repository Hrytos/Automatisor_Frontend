import { supabase } from '../lib/supabaseClient.js'
import { getTeamId } from '../lib/teamId.js'
import { filterPeopleByDepartment, getTeamPlanContext, isAccountPeopleVisible } from '../plans/index.js'
import { normalizeIcpSegmentId } from './icp.js'
import { ensureCampaignForProject } from './campaigns.js'

function displayUserName(user) {
  return (
    user?.full_name ||
    [user?.first_name, user?.last_name].filter(Boolean).join(' ') ||
    user?.email ||
    ''
  )
}

async function resolveOwnerName(explicit) {
  const trimmed = String(explicit || '').trim()
  if (trimmed && trimmed !== '—') return trimmed
  try {
    const { getCurrentAbmUser } = await import('../lib/abmUser.js')
    const user = await getCurrentAbmUser()
    return displayUserName(user) || '—'
  } catch {
    return '—'
  }
}

const PROJECT_SELECT =
  'project_id, team_id, name, status, owner_name, description, created_at, icp_id, icp_fitments'
const PROJECT_SELECT_LEGACY = 'project_id, team_id, name, status, owner_name, description, created_at'

function isMissingIcpColumn(error) {
  return /icp_id|icp_fitments/i.test(error?.message || '')
}

async function ensureProjectIcpLink(projectId, icpId, fitments) {
  const linkedIcpId = normalizeIcpSegmentId(icpId)
  if (!projectId || !linkedIcpId) return

  const { data, error } = await supabase
    .from('automatisor_project')
    .update({
      icp_id: linkedIcpId,
      icp_fitments: fitments,
    })
    .eq('project_id', projectId)
    .select('project_id, icp_id, icp_fitments')
    .maybeSingle()

  if (error) {
    throw new Error(`Failed to link campaign to ideal facility profile: ${error.message}`)
  }
  if (data?.icp_id !== linkedIcpId) {
    throw new Error('Campaign was created but could not be linked to the ideal facility profile (icp_id was not saved).')
  }
}

/**
 * Prospect cohorts = projects for the active team, with membership counts.
 */
export async function listProjects(teamId) {
  const tid = teamId || (await getTeamId())

  let { data: projects, error } = await supabase
    .from('automatisor_project')
    .select(PROJECT_SELECT)
    .eq('team_id', tid)
    .order('created_at', { ascending: false })
  if (error && isMissingIcpColumn(error)) {
    ;({ data: projects, error } = await supabase
      .from('automatisor_project')
      .select(PROJECT_SELECT_LEGACY)
      .eq('team_id', tid)
      .order('created_at', { ascending: false }))
  }
  if (error) throw new Error(`Failed to load projects: ${error.message}`)

  const rows = projects || []
  if (!rows.length) return []

  const ids = rows.map((p) => p.project_id)

  const [accounts, sites, contacts, plan] = await Promise.all([
    supabase.from('automatisor_project_account').select('project_id, account_id').in('project_id', ids),
    supabase.from('automatisor_project_site').select('project_id').in('project_id', ids),
    supabase.from('automatisor_project_contact').select('project_id').in('project_id', ids),
    getTeamPlanContext(tid),
  ])

  if (accounts.error) throw new Error(accounts.error.message)
  if (sites.error) throw new Error(sites.error.message)
  if (contacts.error) throw new Error(contacts.error.message)

  const countBy = (list) => {
    const map = new Map()
    for (const row of list || []) {
      map.set(row.project_id, (map.get(row.project_id) || 0) + 1)
    }
    return map
  }

  const acctCounts = countBy(accounts.data)
  const siteCounts = countBy(sites.data)
  const contactCounts = countBy(contacts.data)

  const accountIdsByProject = new Map()
  const cohortAccountIds = new Set()
  for (const row of accounts.data || []) {
    if (!row.project_id || !row.account_id) continue
    cohortAccountIds.add(row.account_id)
    if (!accountIdsByProject.has(row.project_id)) accountIdsByProject.set(row.project_id, new Set())
    accountIdsByProject.get(row.project_id).add(row.account_id)
  }

  const teamPeopleByAccount = new Map()
  const teamSitesByAccount = new Map()
  if (cohortAccountIds.size) {
    const [{ data: teamContacts, error: teamContactErr }, { data: teamSites, error: teamSiteErr }] =
      await Promise.all([
        supabase
          .from('automatisor_team_contact')
          .select('account_id, department, metadata')
          .eq('team_id', tid)
          .in('account_id', [...cohortAccountIds]),
        supabase
          .from('automatisor_team_site')
          .select('account_id')
          .eq('team_id', tid)
          .in('account_id', [...cohortAccountIds]),
      ])
    if (teamContactErr) throw new Error(teamContactErr.message)
    if (teamSiteErr) throw new Error(teamSiteErr.message)
    for (const row of teamContacts || []) {
      if (!isAccountPeopleVisible(row.account_id, plan)) continue
      const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {}
      const department = row.department || meta.department || 'Others'
      const visible = filterPeopleByDepartment([{ department }], plan.peopleDepartmentFilter)
      if (!visible.length) continue
      teamPeopleByAccount.set(row.account_id, (teamPeopleByAccount.get(row.account_id) || 0) + 1)
    }
    for (const row of teamSites || []) {
      teamSitesByAccount.set(row.account_id, (teamSitesByAccount.get(row.account_id) || 0) + 1)
    }
  }

  const sumForProject = (accountIdSet, countByAccount) => {
    let total = 0
    for (const accountId of accountIdSet) {
      total += countByAccount.get(accountId) || 0
    }
    return total
  }

  const peopleTotalByProject = new Map()
  const facilitiesTotalByProject = new Map()
  for (const [projectId, accountIdSet] of accountIdsByProject) {
    peopleTotalByProject.set(projectId, sumForProject(accountIdSet, teamPeopleByAccount))
    facilitiesTotalByProject.set(projectId, sumForProject(accountIdSet, teamSitesByAccount))
  }

  return rows.map((p) => {
    const facilitiesActive = siteCounts.get(p.project_id) || 0
    const peopleActive = contactCounts.get(p.project_id) || 0
    const peopleTotal = peopleTotalByProject.get(p.project_id) ?? peopleActive
    return {
      id: p.project_id,
      projectId: p.project_id,
      name: p.name,
      status: p.status || 'Active',
      accounts: acctCounts.get(p.project_id) || 0,
      facilitiesActive,
      facilitiesTotal: Math.max(facilitiesActive, facilitiesTotalByProject.get(p.project_id) || facilitiesActive),
      peopleActive,
      peopleTotal: Math.max(peopleActive, peopleTotal),
      owner: p.owner_name || '—',
      description: p.description || '',
      icpId: p.icp_id || null,
      icpFitments: Array.isArray(p.icp_fitments) ? p.icp_fitments : [],
    }
  })
}

function formatProjectTimestamp(date = new Date()) {
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

/** Mark cohort and all its campaign rows archived. */
export async function archiveProject(projectId) {
  const id = String(projectId || '').trim()
  if (!id) throw new Error('Missing cohort id')

  const latestUpdate = formatProjectTimestamp()
  const { error: projectErr } = await supabase
    .from('automatisor_project')
    .update({ status: 'Archived' })
    .eq('project_id', id)
  if (projectErr) throw new Error(`Failed to archive cohort: ${projectErr.message}`)

  const { error: campaignErr } = await supabase
    .from('automatisor_campaign')
    .update({
      status: 'Archived',
      latest_update: `Cohort archived · ${latestUpdate}`,
    })
    .eq('project_id', id)
  if (campaignErr) throw new Error(`Failed to archive cohort campaigns: ${campaignErr.message}`)

  return { status: 'Archived', latestUpdate: `Cohort archived · ${latestUpdate}` }
}

export async function updateCohortName(projectId, name) {
  const trimmed = String(name || '').trim()
  if (!projectId) throw new Error('Missing cohort id')
  if (!trimmed) throw new Error('Cohort name is required')

  const latestUpdate = formatProjectTimestamp()
  const { error: projectErr } = await supabase
    .from('automatisor_project')
    .update({ name: trimmed })
    .eq('project_id', projectId)
  if (projectErr) throw new Error(`Failed to update cohort name: ${projectErr.message}`)

  const { error: campaignErr } = await supabase
    .from('automatisor_campaign')
    .update({ name: trimmed, latest_update: latestUpdate })
    .eq('project_id', projectId)
  if (campaignErr) throw new Error(`Failed to update campaign name: ${campaignErr.message}`)

  return { name: trimmed, latestUpdate }
}

export async function getProject(projectId) {
  let { data, error } = await supabase
    .from('automatisor_project')
    .select(PROJECT_SELECT)
    .eq('project_id', projectId)
    .maybeSingle()
  if (error && isMissingIcpColumn(error)) {
    ;({ data, error } = await supabase
      .from('automatisor_project')
      .select(PROJECT_SELECT_LEGACY)
      .eq('project_id', projectId)
      .maybeSingle())
  }
  if (error) throw new Error(`Failed to load project: ${error.message}`)
  if (!data) return null
  return {
    id: data.project_id,
    projectId: data.project_id,
    teamId: data.team_id,
    name: data.name,
    status: data.status || 'Active',
    owner: data.owner_name || '—',
    description: data.description || '',
    icpId: data.icp_id || null,
    icpFitments: Array.isArray(data.icp_fitments) ? data.icp_fitments : [],
  }
}

/** icp_id → project_id for the active team (synced cohorts only). */
export async function listIcpLinkedProjectIds(teamId) {
  const tid = teamId || (await getTeamId())
  const { data, error } = await supabase
    .from('automatisor_project')
    .select('project_id, icp_id')
    .eq('team_id', tid)
    .not('icp_id', 'is', null)
  if (error) throw new Error(`Failed to load synced campaigns: ${error.message}`)
  return Object.fromEntries((data || []).filter((row) => row.icp_id).map((row) => [row.icp_id, row.project_id]))
}

export async function getProjectByIcpId(icpId, teamId) {
  const tid = teamId || (await getTeamId())
  const id = String(icpId || '').trim()
  if (!id) return null
  const { data, error } = await supabase
    .from('automatisor_project')
    .select('project_id, team_id, name, status, owner_name, description, created_at, icp_id, icp_fitments')
    .eq('team_id', tid)
    .eq('icp_id', id)
    .maybeSingle()
  if (error) throw new Error(`Failed to load synced campaign: ${error.message}`)
  if (!data) return null
  return getProject(data.project_id)
}

/**
 * Create a prospect cohort (project) and link selected accounts.
 * rows: [{ name, accounts: [{ id }] }] from NewCohortModal
 */
export async function createProject({
  name,
  accountIds = [],
  ownerName,
  icpId,
  icp_id,
  icpFitments,
  sites = [],
} = {}) {
  const trimmedName = String(name || '').trim()
  if (!trimmedName) throw new Error('Cohort name is required.')

  const tid = await getTeamId()
  const linkedIcpId = normalizeIcpSegmentId(icpId ?? icp_id)
  const fitments = [...new Set((icpFitments || []).map((value) => String(value || '').trim()).filter(Boolean))]
  if (fitments.length && !linkedIcpId) {
    throw new Error('Ideal facility profile id is required to create a synced campaign.')
  }
  const ids = [...new Set((accountIds || []).map((id) => String(id || '').trim()).filter(Boolean))]

  // Linking is idempotent, so an ICP cohort left incomplete by an earlier failure is filled in here.
  const linkCohortContents = async (projectId) => {
    if (ids.length) {
      const { addAccountsToProject } = await import('./accounts.js')
      await addAccountsToProject(projectId, ids)
    }
    if (sites.length) {
      const { addSitesToProject } = await import('./facilities.js')
      await addSitesToProject(projectId, sites)
    }
    await ensureCampaignForProject(projectId, { cohortName: trimmedName })
  }

  if (linkedIcpId) {
    const existing = await getProjectByIcpId(linkedIcpId, tid)
    if (existing) {
      await ensureProjectIcpLink(existing.id, linkedIcpId, fitments)
      await linkCohortContents(existing.id)
      const rows = await listProjects(tid)
      return rows.find((p) => p.id === existing.id) || existing
    }
  }

  const owner = await resolveOwnerName(ownerName)
  const payload = {
    team_id: tid,
    name: trimmedName,
    status: 'Active',
    owner_name: owner,
    description: '',
  }
  if (linkedIcpId) {
    payload.icp_id = linkedIcpId
    payload.icp_fitments = fitments
  }

  let { data: project, error } = await supabase.from('automatisor_project').insert(payload).select('project_id').single()

  if (error && linkedIcpId && /icp_id|foreign key|23503/i.test(error.message || '')) {
    const fallbackPayload = { ...payload }
    delete fallbackPayload.icp_id
    delete fallbackPayload.icp_fitments
    ;({ data: project, error } = await supabase
      .from('automatisor_project')
      .insert(fallbackPayload)
      .select('project_id')
      .single())
  }

  if (error) {
    if (linkedIcpId && /duplicate|unique|23505/i.test(error.message)) {
      const existing = await getProjectByIcpId(linkedIcpId, tid)
      if (existing) {
        await ensureProjectIcpLink(existing.id, linkedIcpId, fitments)
        await linkCohortContents(existing.id)
        const rows = await listProjects(tid)
        return rows.find((p) => p.id === existing.id) || existing
      }
    }
    throw new Error(`Failed to create cohort: ${error.message}`)
  }

  const projectId = project.project_id

  if (linkedIcpId) {
    await ensureProjectIcpLink(projectId, linkedIcpId, fitments)
  }

  await linkCohortContents(projectId)

  const rows = await listProjects(tid)
  return rows.find((p) => p.id === projectId) || {
    id: projectId,
    projectId,
    name: trimmedName,
    status: 'Active',
    accounts: ids.length,
    facilitiesActive: 0,
    facilitiesTotal: 0,
    peopleActive: 0,
    peopleTotal: 0,
    owner,
    description: '',
    icpId: linkedIcpId,
    icpFitments: linkedIcpId ? fitments : [],
  }
}

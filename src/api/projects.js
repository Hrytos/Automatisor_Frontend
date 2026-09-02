import { supabase } from '../lib/supabaseClient.js'
import { getTeamId } from '../lib/teamId.js'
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

  const [accounts, sites, contacts] = await Promise.all([
    supabase.from('automatisor_project_account').select('project_id').in('project_id', ids),
    supabase.from('automatisor_project_site').select('project_id').in('project_id', ids),
    supabase.from('automatisor_project_contact').select('project_id').in('project_id', ids),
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

  // Team portfolio totals (denominator for "N of M")
  const [{ count: teamSites }, { count: teamContacts }] = await Promise.all([
    supabase
      .from('automatisor_team_site')
      .select('*', { count: 'exact', head: true })
      .eq('team_id', tid),
    supabase
      .from('automatisor_team_contact')
      .select('*', { count: 'exact', head: true })
      .eq('team_id', tid),
  ])

  return rows.map((p) => {
    const facilitiesActive = siteCounts.get(p.project_id) || 0
    const peopleActive = contactCounts.get(p.project_id) || 0
    return {
      id: p.project_id,
      projectId: p.project_id,
      name: p.name,
      status: p.status || 'Active',
      accounts: acctCounts.get(p.project_id) || 0,
      facilitiesActive,
      facilitiesTotal: teamSites ?? facilitiesActive,
      peopleActive,
      peopleTotal: teamContacts ?? peopleActive,
      owner: p.owner_name || '—',
      description: p.description || '',
      icpId: p.icp_id || null,
      icpFitments: Array.isArray(p.icp_fitments) ? p.icp_fitments : [],
    }
  })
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
  if (error) throw new Error(`Failed to load ICP cohorts: ${error.message}`)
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
  if (error) throw new Error(`Failed to load ICP cohort: ${error.message}`)
  if (!data) return null
  return getProject(data.project_id)
}

/**
 * Create a prospect cohort (project) and link selected accounts.
 * rows: [{ name, accounts: [{ id }] }] from NewCohortModal
 */
export async function createProject({ name, accountIds = [], ownerName, icpId, icpFitments, sites = [] } = {}) {
  const trimmedName = String(name || '').trim()
  if (!trimmedName) throw new Error('Cohort name is required.')

  const tid = await getTeamId()
  const linkedIcpId = String(icpId || '').trim() || null
  const fitments = [...new Set((icpFitments || []).map((value) => String(value || '').trim()).filter(Boolean))]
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
      await linkCohortContents(existing.id)
      return existing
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

  const { data: project, error } = await supabase.from('automatisor_project').insert(payload).select('project_id').single()

  if (error) {
    if (linkedIcpId && /duplicate|unique|23505/i.test(error.message)) {
      const existing = await getProjectByIcpId(linkedIcpId, tid)
      if (existing) {
        await linkCohortContents(existing.id)
        return existing
      }
    }
    throw new Error(`Failed to create cohort: ${error.message}`)
  }

  const projectId = project.project_id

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

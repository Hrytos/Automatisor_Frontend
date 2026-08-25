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

/**
 * Prospect cohorts = projects for the active team, with membership counts.
 */
export async function listProjects(teamId) {
  const tid = teamId || (await getTeamId())

  const { data: projects, error } = await supabase
    .from('automatisor_project')
    .select('project_id, team_id, name, status, owner_name, description, created_at')
    .eq('team_id', tid)
    .order('created_at', { ascending: false })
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
    }
  })
}

export async function getProject(projectId) {
  const { data, error } = await supabase
    .from('automatisor_project')
    .select('project_id, team_id, name, status, owner_name, description, created_at')
    .eq('project_id', projectId)
    .maybeSingle()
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
  }
}

/**
 * Create a prospect cohort (project) and link selected accounts.
 * rows: [{ name, accounts: [{ id }] }] from NewCohortModal
 */
export async function createProject({ name, accountIds = [], ownerName } = {}) {
  const trimmedName = String(name || '').trim()
  if (!trimmedName) throw new Error('Cohort name is required.')

  const tid = await getTeamId()
  const owner = await resolveOwnerName(ownerName)
  const { data: project, error } = await supabase
    .from('automatisor_project')
    .insert({
      team_id: tid,
      name: trimmedName,
      status: 'Active',
      owner_name: owner,
      description: '',
    })
    .select('project_id')
    .single()

  if (error) throw new Error(`Failed to create cohort: ${error.message}`)

  const projectId = project.project_id
  const ids = [...new Set((accountIds || []).map((id) => String(id || '').trim()).filter(Boolean))]

  if (ids.length) {
    const { addAccountsToProject } = await import('./accounts.js')
    await addAccountsToProject(projectId, ids)
  }

  await ensureCampaignForProject(projectId, { cohortName: trimmedName })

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
  }
}

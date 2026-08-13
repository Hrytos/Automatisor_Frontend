import { supabase } from '../lib/supabaseClient.js'
import { getTeamId } from '../lib/teamId.js'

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

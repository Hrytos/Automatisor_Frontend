import { supabase } from '../lib/supabaseClient.js'
import { getTeamId } from '../lib/teamId.js'
import { filterPeopleForPlan, getTeamPlanContext } from '../plans/index.js'
import { listTeamPeople, updateTeamPersonFields, updateTeamPersonMetadata } from './portfolio.js'

const DEFAULT_DEPARTMENT = 'Others'
const DEFAULT_SENIORITY = 'Execution'

/** People landing page — team_contact → contacts (plan-filtered by department). */
export async function listPeopleDirectory() {
  const [rows, plan] = await Promise.all([listTeamPeople(), getTeamPlanContext()])
  return filterPeopleForPlan(rows, plan)
}

/** People for one platform account (team portfolio panels). */
export async function listPeople(accountId) {
  const [rows, plan] = await Promise.all([listTeamPeople(), getTeamPlanContext()])
  return filterPeopleForPlan(rows, plan)
    .filter((r) => r.accountId === accountId)
    .map((r) => ({
      key: r.contactId || r.personKey,
      name: r.name,
      designation: r.designation,
      location: r.location,
      linkedinUrl: r.linkedinUrl,
      department: r.department,
      seniority: r.seniority,
      isTarget: r.isTarget,
      cohorts: r.cohorts,
    }))
}

/**
 * People in an open cohort — membership from project_contact.team_contact_id;
 * identity + dept/seniority from team_contact → contacts.
 */
export async function listProjectPeople(projectId, accountId) {
  if (!projectId || !accountId) return []
  const [tid, plan] = await Promise.all([getTeamId(), getTeamPlanContext()])

  const { data: links, error } = await supabase
    .from('automatisor_project_contact')
    .select('team_contact_id')
    .eq('project_id', projectId)
    .eq('team_id', tid)
    .eq('account_id', accountId)
  if (error) throw new Error(`Failed to load project contacts: ${error.message}`)
  if (!links?.length) return []

  const teamContactIds = links.map((l) => l.team_contact_id)
  const { data: teamLinks, error: tErr } = await supabase
    .from('automatisor_team_contact')
    .select('id, contact_id, department, seniority, metadata')
    .eq('team_id', tid)
    .eq('account_id', accountId)
    .in('id', teamContactIds)
  if (tErr) throw tErr
  if (!teamLinks?.length) return []

  const contactIds = teamLinks.map((t) => t.contact_id)
  const { data: contacts, error: cErr } = await supabase
    .from('contacts')
    .select('id, full_name, job_title, location, linkedin_url')
    .in('id', contactIds)
  if (cErr) throw cErr

  const contactById = new Map((contacts || []).map((c) => [c.id, c]))
  const teamById = new Map((teamLinks || []).map((t) => [t.id, t]))

  const rows = links
    .map((link) => {
      const team = teamById.get(link.team_contact_id)
      if (!team) return null
      const person = contactById.get(team.contact_id)
      if (!person) return null
      const meta = team.metadata && typeof team.metadata === 'object' ? team.metadata : {}
      return {
        key: team.contact_id,
        name: person.full_name || '',
        designation: person.job_title || '',
        location: person.location || '',
        linkedinUrl: person.linkedin_url || '',
        department: team.department || meta.department || DEFAULT_DEPARTMENT,
        seniority: team.seniority || meta.seniority || DEFAULT_SENIORITY,
        isTarget: true,
        cohorts: Number.isFinite(Number(meta.cohorts)) ? Number(meta.cohorts) : 1,
      }
    })
    .filter(Boolean)

  return filterPeopleForPlan(rows, plan)
}

/**
 * Update department/seniority on team_contact columns; isTarget on metadata.
 * Identity fields (name, title, etc.) still update master contacts.
 */
export async function updatePerson(accountId, personKey, patch) {
  const tid = await getTeamId()
  const { data, error } = await supabase
    .from('automatisor_team_contact')
    .select('id, department, seniority, metadata')
    .eq('team_id', tid)
    .eq('account_id', accountId)
    .eq('contact_id', personKey)
    .maybeSingle()
  if (error) throw error
  if (!data) throw new Error('Team contact not found')

  const fieldPatch = {}
  if (patch.department !== undefined) fieldPatch.department = patch.department
  if (patch.seniority !== undefined) fieldPatch.seniority = patch.seniority

  const metaPatch = {}
  if (patch.isTarget !== undefined) metaPatch.isTarget = !!patch.isTarget
  if (patch.cohorts !== undefined) metaPatch.cohorts = Number(patch.cohorts) || 0

  if (Object.keys(fieldPatch).length) {
    await updateTeamPersonFields(data.id, fieldPatch)
  }

  if (Object.keys(metaPatch).length) {
    await updateTeamPersonMetadata(data.id, metaPatch)
  }

  if (patch.isTarget !== undefined) {
    await syncProjectContactsForTarget(tid, accountId, data.id, !!patch.isTarget)
  }

  const contactPatch = {}
  if (patch.name !== undefined) contactPatch.full_name = patch.name
  if (patch.designation !== undefined) contactPatch.job_title = patch.designation
  if (patch.location !== undefined) contactPatch.location = patch.location
  if (patch.linkedinUrl !== undefined) contactPatch.linkedin_url = patch.linkedinUrl
  if (Object.keys(contactPatch).length) {
    const { error: cErr } = await supabase.from('contacts').update(contactPatch).eq('id', personKey)
    if (cErr) throw cErr
  }
}

/**
 * Add people: insert contacts + team_contact links.
 * rows: [{ name, designation, location, linkedinUrl, department, seniority }]
 */
export async function addPeople(accountId, rows) {
  const tid = await getTeamId()
  const additions = []

  for (const r of rows || []) {
    const name = String(r.name || '').trim()
    if (!name) continue

    const { data: contact, error: cErr } = await supabase
      .from('contacts')
      .insert({
        account_id: accountId,
        full_name: name,
        job_title: r.designation?.trim() || null,
        location: r.location?.trim() || null,
        linkedin_url: r.linkedinUrl?.trim() || null,
      })
      .select('id')
      .single()
    if (cErr) throw cErr

    const { error: linkErr } = await supabase.from('automatisor_team_contact').insert({
      team_id: tid,
      account_id: accountId,
      contact_id: contact.id,
      department: r.department || DEFAULT_DEPARTMENT,
      seniority: r.seniority || DEFAULT_SENIORITY,
      metadata: { isTarget: false, cohorts: 0 },
    })
    if (linkErr) throw linkErr

    additions.push({
      key: contact.id,
      name,
      designation: r.designation?.trim() || '',
      location: r.location?.trim() || '',
      linkedinUrl: r.linkedinUrl?.trim() || '',
      department: r.department || 'Others',
      seniority: r.seniority || 'Execution',
      isTarget: false,
    })
  }

  return additions
}

/**
 * Target checkbox → cohort membership on automatisor_project_contact (team_contact_id).
 */
export async function syncProjectContactsForTarget(teamId, accountId, teamContactId, isTarget) {
  if (!isTarget) {
    const { error } = await supabase
      .from('automatisor_project_contact')
      .delete()
      .eq('team_id', teamId)
      .eq('account_id', accountId)
      .eq('team_contact_id', teamContactId)
    if (error) throw new Error(`Failed to remove project contact: ${error.message}`)
    return
  }

  const { data: projectLinks, error } = await supabase
    .from('automatisor_project_account')
    .select('project_id')
    .eq('team_id', teamId)
    .eq('account_id', accountId)
  if (error) throw new Error(`Failed to load project accounts: ${error.message}`)

  for (const link of projectLinks || []) {
    const { data: exists, error: findErr } = await supabase
      .from('automatisor_project_contact')
      .select('id')
      .eq('project_id', link.project_id)
      .eq('team_contact_id', teamContactId)
      .maybeSingle()
    if (findErr) throw new Error(`Failed to look up project contact: ${findErr.message}`)
    if (exists) continue

    const { error: insErr } = await supabase.from('automatisor_project_contact').insert({
      project_id: link.project_id,
      team_id: teamId,
      account_id: accountId,
      team_contact_id: teamContactId,
    })
    if (insErr) throw new Error(`Failed to add project contact: ${insErr.message}`)
  }
}

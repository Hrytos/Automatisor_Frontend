import { supabase } from '../lib/supabaseClient.js'
import { getTeamId } from '../lib/teamId.js'
import {
  filterPeopleByDepartment,
  filterPeopleForPlan,
  getTeamPlanContext,
  isAccountPeopleVisible,
} from '../plans/index.js'
import { listTeamPeople, updateTeamPersonFields } from './portfolio.js'
import { selectAll, selectAllIn } from '../lib/supabasePages.js'

const DEFAULT_DEPARTMENT = 'Others'
const DEFAULT_SENIORITY = 'Execution'

function readDepartment(row) {
  const meta = row.metadata && typeof row.metadata === 'object' ? row.metadata : {}
  return row.department || meta.department || DEFAULT_DEPARTMENT
}

function isPlanVisibleTeamContact(row, plan) {
  if (!isAccountPeopleVisible(row.account_id, plan)) return false
  const department = readDepartment(row)
  return filterPeopleByDepartment([{ department }], plan.peopleDepartmentFilter).length > 0
}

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
 * Cohort People UI: roster from automatisor_team_contact; isTarget from automatisor_project_contact
 * (rows appear only after the user selects them in People / Edit, or adds someone with projectId).
 */
export async function listPeopleForCohort(projectId, accountId) {
  if (!accountId) return []
  const [tid, teamRows] = await Promise.all([getTeamId(), listTeamPeople()])

  let inCohortIds = new Set()
  if (projectId) {
    let cohortLinks
    try {
      cohortLinks = await selectAll(
        () =>
          supabase
            .from('automatisor_project_contact')
            .select('team_contact_id')
            .eq('project_id', projectId)
            .eq('team_id', tid)
            .eq('account_id', accountId),
        { orderColumn: 'id' },
      )
    } catch (linkErr) {
      throw new Error(`Failed to load cohort contacts: ${linkErr.message}`)
    }
    inCohortIds = new Set(cohortLinks.map((row) => row.team_contact_id).filter(Boolean))
  }

  return teamRows
    .filter((row) => row.accountId === accountId)
    .map((row) => ({
      key: row.contactId || row.personKey,
      teamContactId: row.teamContactId,
      name: row.name,
      designation: row.designation,
      location: row.location,
      linkedinUrl: row.linkedinUrl,
      department: row.department,
      seniority: row.seniority,
      isTarget: inCohortIds.has(row.teamContactId),
      cohorts: row.cohorts,
    }))
}

/**
 * People in an open cohort — membership from project_contact.team_contact_id;
 * identity + dept/seniority from team_contact → contacts.
 */
export async function listProjectPeople(projectId, accountId) {
  if (!projectId || !accountId) return []
  const [tid, plan] = await Promise.all([getTeamId(), getTeamPlanContext()])

  let links
  try {
    links = await selectAll(
      () =>
        supabase
          .from('automatisor_project_contact')
          .select('team_contact_id')
          .eq('project_id', projectId)
          .eq('team_id', tid)
          .eq('account_id', accountId),
      { orderColumn: 'id' },
    )
  } catch (error) {
    throw new Error(`Failed to load project contacts: ${error.message}`)
  }
  if (!links.length) return []

  const teamContactIds = links.map((l) => l.team_contact_id)
  const teamLinks = await selectAllIn(
    'automatisor_team_contact',
    'id, contact_id, department, seniority, metadata',
    'id',
    teamContactIds,
    {
      orderColumn: 'id',
      filter: (query) => query.eq('team_id', tid).eq('account_id', accountId),
    },
  )
  if (!teamLinks.length) return []

  const contactIds = teamLinks.map((t) => t.contact_id)
  const contacts = await selectAllIn(
    'contacts',
    'id, full_name, job_title, location, linkedin_url',
    'id',
    contactIds,
    { orderColumn: 'id' },
  )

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
        accountId,
        name: person.full_name || '',
        designation: person.job_title || '',
        location: person.location || '',
        linkedinUrl: person.linkedin_url || '',
        department: readDepartment(team),
        seniority: team.seniority || meta.seniority || DEFAULT_SENIORITY,
        isTarget: true,
        cohorts: Number.isFinite(Number(meta.cohorts)) ? Number(meta.cohorts) : 1,
      }
    })
    .filter(Boolean)

  return filterPeopleForPlan(rows, plan)
}

async function setPersonCohortMembership({ projectId, accountId, teamContactId, inCohort }) {
  const teamId = await getTeamId()
  if (inCohort) {
    const { error } = await supabase.from('automatisor_project_contact').upsert(
      {
        project_id: projectId,
        team_id: teamId,
        account_id: accountId,
        team_contact_id: teamContactId,
      },
      { onConflict: 'project_id,team_contact_id' },
    )
    if (error) throw new Error(`Failed to add person to cohort: ${error.message}`)
    return
  }

  const { error } = await supabase
    .from('automatisor_project_contact')
    .delete()
    .eq('project_id', projectId)
    .eq('team_contact_id', teamContactId)
  if (error) throw new Error(`Failed to remove person from cohort: ${error.message}`)
}

/**
 * Bulk-add plan-visible team contacts into project_contact (maintenance / scripts only).
 * Normal cohort flow: show team_contact roster; user Target toggles write project_contact.
 */
export async function addPeopleToProject(projectId, accountIds) {
  if (!projectId || !accountIds?.length) return
  const teamId = await getTeamId()
  const plan = await getTeamPlanContext(teamId)
  const ids = [...new Set(accountIds.map((id) => String(id || '').trim()).filter(Boolean))]
  if (!ids.length) return

  let teamContacts
  try {
    teamContacts = await selectAllIn(
      'automatisor_team_contact',
      'id, account_id, department, metadata',
      'account_id',
      ids,
      { orderColumn: 'id', filter: (query) => query.eq('team_id', teamId) },
    )
  } catch (error) {
    throw new Error(`Failed to load team contacts: ${error.message}`)
  }

  const rows = []
  const seen = new Set()
  for (const contact of teamContacts || []) {
    if (!contact.account_id || !contact.id) continue
    if (!isPlanVisibleTeamContact(contact, plan)) continue
    const key = `${projectId}:${contact.id}`
    if (seen.has(key)) continue
    seen.add(key)
    rows.push({
      project_id: projectId,
      team_id: teamId,
      account_id: contact.account_id,
      team_contact_id: contact.id,
    })
  }
  if (!rows.length) return

  const { error: insErr } = await supabase.from('automatisor_project_contact').upsert(rows, {
    onConflict: 'project_id,team_contact_id',
  })
  if (insErr) throw new Error(`Failed to add people to cohort: ${insErr.message}`)
}

/**
 * Update department/seniority on team_contact; cohort Target toggles project_contact for one cohort.
 */
export async function updatePersonInCohort(projectId, accountId, personKey, patch) {
  if (!projectId) throw new Error('projectId is required')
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
  if (Object.keys(fieldPatch).length) {
    await updateTeamPersonFields(data.id, fieldPatch)
  }

  if (patch.isTarget !== undefined) {
    await setPersonCohortMembership({
      projectId,
      accountId,
      teamContactId: data.id,
      inCohort: !!patch.isTarget,
    })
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
 * Update department/seniority on team_contact columns.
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
  if (Object.keys(fieldPatch).length) {
    await updateTeamPersonFields(data.id, fieldPatch)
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
export async function addPeople(accountId, rows, { projectId } = {}) {
  const tid = await getTeamId()
  const plan = projectId ? await getTeamPlanContext(tid) : null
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

    const department = r.department || DEFAULT_DEPARTMENT
    const seniority = r.seniority || DEFAULT_SENIORITY
    const { data: teamLink, error: linkErr } = await supabase
      .from('automatisor_team_contact')
      .insert({
        team_id: tid,
        account_id: accountId,
        contact_id: contact.id,
        department,
        seniority,
        metadata: { cohorts: 0 },
      })
      .select('id')
      .single()
    if (linkErr) throw linkErr

    if (projectId && teamLink?.id) {
      const teamRow = {
        account_id: accountId,
        department,
        metadata: {},
      }
      if (!plan || isPlanVisibleTeamContact(teamRow, plan)) {
        await setPersonCohortMembership({
          projectId,
          accountId,
          teamContactId: teamLink.id,
          inCohort: true,
        })
      }
    }

    additions.push({
      key: contact.id,
      name,
      designation: r.designation?.trim() || '',
      location: r.location?.trim() || '',
      linkedinUrl: r.linkedinUrl?.trim() || '',
      department,
      seniority,
      isTarget: !!projectId,
    })
  }

  return additions
}

import { apiPost } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'
import { filterPeopleForPlan, getTeamPlanContext } from '../plans/index.js'
import { listTeamPeople } from './portfolio.js'

/** People landing page — team_contact → contacts (plan-filtered by department). */
export function resolvePersonOutreachEmail(contactEmail, teamMetadata, teamRow = {}) {
  const column = String(teamRow.outreach_email ?? '').trim()
  if (column) return column
  const meta = teamMetadata && typeof teamMetadata === 'object' ? teamMetadata : {}
  const override = String(meta.outreach_email ?? meta.outreachEmail ?? '').trim()
  if (override) return override
  return String(contactEmail || '').trim()
}

export async function listPeopleDirectory() {
  const [rows, plan] = await Promise.all([listTeamPeople(), getTeamPlanContext()])
  return filterPeopleForPlan(rows, plan)
}

/** People for one platform account (team portfolio panels). */
export async function listPeople(accountId) {
  const [rows, plan] = await Promise.all([listTeamPeople(undefined, { accountId }), getTeamPlanContext()])
  return filterPeopleForPlan(rows, plan)
    .filter((r) => r.accountId === accountId)
    .map((r) => ({
      key: r.contactId || r.personKey,
      name: r.name,
      designation: r.designation,
      location: r.location,
      linkedinUrl: r.linkedinUrl,
      email: r.email || '',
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
  const [tid, teamRows] = await Promise.all([getTeamId(), listTeamPeople(undefined, { accountId })])

  let inCohortIds = new Set()
  if (projectId) {
    const ids = await apiPost('/people/cohort-team-contact-ids', { projectId, teamId: tid, accountId })
    inCohortIds = new Set(ids || [])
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
      email: row.email || '',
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
  const teamId = await getTeamId()
  return (await apiPost('/people/list-project-people', { projectId, accountId, teamId })) || []
}

/**
 * Bulk-add plan-visible team contacts into project_contact (maintenance / scripts only).
 * Normal cohort flow: show team_contact roster; user Target toggles write project_contact.
 */
export async function addPeopleToProject(projectId, accountIds) {
  if (!projectId || !accountIds?.length) return
  const teamId = await getTeamId()
  await apiPost('/people/add-people-to-project', { teamId, projectId, accountIds })
}

/**
 * Update department/seniority on team_contact; cohort Target toggles project_contact for one cohort.
 */
export async function updatePersonInCohort(projectId, accountId, personKey, patch) {
  if (!projectId) throw new Error('projectId is required')
  const teamId = await getTeamId()
  await apiPost('/people/update-person-in-cohort', { teamId, projectId, accountId, personKey, patch })
}

/**
 * Update department/seniority on team_contact columns.
 * Identity fields (name, title, etc.) still update master contacts.
 */
export async function updatePerson(accountId, personKey, patch) {
  const teamId = await getTeamId()
  await apiPost('/people/update-person', { teamId, accountId, personKey, patch })
}

/**
 * Add people: insert contacts + team_contact links.
 * rows: [{ name, designation, location, linkedinUrl, department, seniority }]
 */
export async function addPeople(accountId, rows, { projectId } = {}) {
  const teamId = await getTeamId()
  return (await apiPost('/people/add-people', { teamId, accountId, people: rows || [], projectId: projectId || null })) || []
}

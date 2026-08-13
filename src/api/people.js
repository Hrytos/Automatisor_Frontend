import { supabase } from '../lib/supabaseClient.js'
import { getTeamId } from '../lib/teamId.js'
import { listTeamPeople, updateTeamPersonMetadata } from './portfolio.js'

/** People landing page — team_contact → contacts. */
export async function listPeopleDirectory() {
  return listTeamPeople()
}

/** People for one platform account (panels / edit). */
export async function listPeople(accountId) {
  const rows = await listTeamPeople()
  return rows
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
 * Update department/seniority/isTarget on team_contact.metadata.
 * PeoplePage passes accountId + personKey; we resolve team_contact by contact_id.
 */
export async function updatePerson(accountId, personKey, patch) {
  const tid = await getTeamId()
  const { data, error } = await supabase
    .from('automatisor_team_contact')
    .select('id, metadata')
    .eq('team_id', tid)
    .eq('account_id', accountId)
    .eq('contact_id', personKey)
    .maybeSingle()
  if (error) throw error
  if (!data) throw new Error('Team contact not found')

  const metaPatch = {}
  if (patch.department !== undefined) metaPatch.department = patch.department
  if (patch.seniority !== undefined) metaPatch.seniority = patch.seniority
  if (patch.isTarget !== undefined) metaPatch.isTarget = !!patch.isTarget
  if (patch.cohorts !== undefined) metaPatch.cohorts = Number(patch.cohorts) || 0

  if (Object.keys(metaPatch).length) {
    await updateTeamPersonMetadata(data.id, metaPatch)
  }

  if (patch.isTarget !== undefined) {
    await syncProjectContactsForTarget(tid, accountId, personKey, !!patch.isTarget)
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
      metadata: {
        department: r.department || 'Others',
        seniority: r.seniority || 'Execution',
        isTarget: false,
        cohorts: 0,
      },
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
 * Target checkbox → cohort membership.
 * When a person is marked Target, they join every project that already includes this account.
 * Unchecking Target removes them from those project_contact rows.
 */
export async function syncProjectContactsForTarget(teamId, accountId, contactId, isTarget) {
  if (!isTarget) {
    const { error } = await supabase
      .from('automatisor_project_contact')
      .delete()
      .eq('team_id', teamId)
      .eq('account_id', accountId)
      .eq('contact_id', contactId)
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
      .eq('contact_id', contactId)
      .maybeSingle()
    if (findErr) throw new Error(`Failed to look up project contact: ${findErr.message}`)
    if (exists) continue

    const { error: insErr } = await supabase.from('automatisor_project_contact').insert({
      project_id: link.project_id,
      team_id: teamId,
      account_id: accountId,
      contact_id: contactId,
    })
    if (insErr) throw new Error(`Failed to add project contact: ${insErr.message}`)
  }
}

/**
 * Sync people join tables for one or all teams:
 *
 *   1) Backfill automatisor_team_contact.department / .seniority from contacts columns
 *   2) Strip department/seniority from team_contact.metadata (keep isTarget, cohorts)
 *   3) Link platform contacts → automatisor_team_contact for every team account
 *   4) Sync automatisor_project_contact membership from Target (team_contact_id)
 *
 * Team scope (first match wins):
 *   --team-id <uuid>  |  VITE_ABM_TEAM_ID  |  admin team for VITE_ABM_CHAT_CUSTOMER_ID
 *   --all-teams       sync every row in automatisor_team
 *
 * Prerequisites:
 *   supabase/migrate_team_project_contact_fields.sql
 *   supabase/migrate_project_contact_team_contact_id.sql
 *
 * Usage:
 *   node scripts/sync-team-people-contacts.mjs
 *   node scripts/sync-team-people-contacts.mjs --team-id <uuid>
 *   node scripts/sync-team-people-contacts.mjs --all-teams
 */
import {
  createSupabaseClient,
  listAllTeamIds,
  loadEnvLocal,
  parseCliArgs,
  resolveTeamId,
} from './lib/scriptEnv.mjs'

const DEFAULT_DEPARTMENT = 'Others'
const DEFAULT_SENIORITY = 'Execution'
const DEFAULT_META = { isTarget: false, cohorts: 0 }

function asMeta(raw) {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
}

function readTargeting(meta) {
  const m = asMeta(meta)
  return {
    isTarget: !!m.isTarget,
    cohorts: Number.isFinite(Number(m.cohorts)) ? Number(m.cohorts) : 0,
  }
}

function readDeptSen(row) {
  const meta = asMeta(row.metadata)
  return {
    department:
      String(row.department || meta.department || DEFAULT_DEPARTMENT).trim() || DEFAULT_DEPARTMENT,
    seniority:
      String(row.seniority || meta.seniority || DEFAULT_SENIORITY).trim() || DEFAULT_SENIORITY,
  }
}

function readDeptSenFromContact(contact) {
  return {
    department:
      String(contact?.department || DEFAULT_DEPARTMENT).trim() || DEFAULT_DEPARTMENT,
    seniority:
      String(contact?.seniority || DEFAULT_SENIORITY).trim() || DEFAULT_SENIORITY,
  }
}

/** Prefer master contacts columns, then existing team_contact fields/metadata. */
function resolveDeptSen(contact, teamRow) {
  const fromTeam = readDeptSen(teamRow || {})
  if (contact?.department || contact?.seniority) {
    return readDeptSenFromContact({
      department: contact.department || fromTeam.department,
      seniority: contact.seniority || fromTeam.seniority,
    })
  }
  return fromTeam
}

export async function syncTeamPeopleContacts(sb, teamId) {
  const stats = {
    teamId,
    teamFieldsBackfilled: 0,
    teamFieldsFromContacts: 0,
    teamMetaCleaned: 0,
    teamLinksAdded: 0,
    teamLinksSkipped: 0,
    projectAdded: 0,
    projectSkipped: 0,
    projectRemoved: 0,
    teamContactsTotal: 0,
    projectContactsTotal: 0,
  }

  const { data: teamRows, error: teamErr } = await sb
    .from('automatisor_team_contact')
    .select('id, contact_id, department, seniority, metadata')
    .eq('team_id', teamId)

  if (teamErr) {
    const err = new Error(teamErr.message)
    err.hint = 'Run supabase/migrate_team_project_contact_fields.sql in Supabase SQL editor first.'
    throw err
  }

  const contactIds = [...new Set((teamRows || []).map((r) => r.contact_id).filter(Boolean))]
  const contactById = new Map()
  if (contactIds.length) {
    const { data: contactRows, error: contactErr } = await sb
      .from('contacts')
      .select('id, department, seniority')
      .in('id', contactIds)
    if (contactErr) throw new Error(`Failed to load contacts for dept/seniority: ${contactErr.message}`)
    for (const row of contactRows || []) contactById.set(row.id, row)
  }

  for (const row of teamRows || []) {
    const contact = contactById.get(row.contact_id)
    const { department, seniority } = resolveDeptSen(contact, row)
    const meta = asMeta(row.metadata)
    const targeting = readTargeting(meta)
    const nextMeta = {
      ...meta,
      isTarget: targeting.isTarget,
      cohorts: targeting.cohorts,
    }
    delete nextMeta.department
    delete nextMeta.seniority

    const needsFields =
      row.department !== department ||
      row.seniority !== seniority ||
      !row.department ||
      !row.seniority
    const needsMeta =
      meta.department !== undefined ||
      meta.seniority !== undefined ||
      JSON.stringify(meta) !== JSON.stringify(nextMeta)

    if (!needsFields && !needsMeta) continue

    const patch = {}
    if (needsFields) {
      patch.department = department
      patch.seniority = seniority
      stats.teamFieldsBackfilled += 1
      if (contact && (contact.department || contact.seniority)) {
        stats.teamFieldsFromContacts += 1
      }
    }
    if (needsMeta) {
      patch.metadata = nextMeta
      stats.teamMetaCleaned += 1
    }

    const { error: updErr } = await sb.from('automatisor_team_contact').update(patch).eq('id', row.id)
    if (updErr) throw new Error(`team_contact update failed (${row.id}): ${updErr.message}`)
  }

  const { data: teamAccounts, error: acctErr } = await sb
    .from('automatisor_team_account')
    .select('account_id')
    .eq('team_id', teamId)
  if (acctErr) throw new Error(`Failed to load team accounts: ${acctErr.message}`)

  const accountIds = (teamAccounts || []).map((r) => r.account_id)
  if (accountIds.length) {
    const { data: contacts, error: cErr } = await sb
      .from('contacts')
      .select('id, account_id, full_name, department, seniority')
      .in('account_id', accountIds)
    if (cErr) throw new Error(`Failed to load contacts: ${cErr.message}`)

    const { data: existingLinks } = await sb
      .from('automatisor_team_contact')
      .select('contact_id')
      .eq('team_id', teamId)
    const linkedContacts = new Set((existingLinks || []).map((r) => r.contact_id))

    for (const contact of contacts || []) {
      if (linkedContacts.has(contact.id)) {
        stats.teamLinksSkipped += 1
        continue
      }

      const { department, seniority } = readDeptSenFromContact(contact)

      const { error: insErr } = await sb.from('automatisor_team_contact').insert({
        team_id: teamId,
        account_id: contact.account_id,
        contact_id: contact.id,
        department,
        seniority,
        metadata: DEFAULT_META,
      })
      if (insErr) {
        throw new Error(`Insert team_contact failed for ${contact.full_name}: ${insErr.message}`)
      }
      linkedContacts.add(contact.id)
      stats.teamLinksAdded += 1
    }
  }

  const { data: teamPeople, error: reloadErr } = await sb
    .from('automatisor_team_contact')
    .select('id, account_id, metadata')
    .eq('team_id', teamId)
  if (reloadErr) throw new Error(`Failed to reload team contacts: ${reloadErr.message}`)

  const targetedByAccount = new Map()
  for (const row of teamPeople || []) {
    if (!readTargeting(row.metadata).isTarget) continue
    if (!targetedByAccount.has(row.account_id)) targetedByAccount.set(row.account_id, new Set())
    targetedByAccount.get(row.account_id).add(row.id)
  }

  const { data: projectLinks, error: pErr } = await sb
    .from('automatisor_project_account')
    .select('project_id, account_id')
    .eq('team_id', teamId)
  if (pErr) throw new Error(`Failed to load project accounts: ${pErr.message}`)

  for (const link of projectLinks || []) {
    const wanted = targetedByAccount.get(link.account_id) || new Set()

    const { data: existing, error: eErr } = await sb
      .from('automatisor_project_contact')
      .select('id, team_contact_id')
      .eq('project_id', link.project_id)
      .eq('account_id', link.account_id)

    if (eErr) {
      const err = new Error(`Failed to load project contacts: ${eErr.message}`)
      if (/team_contact_id|contact_id/i.test(eErr.message)) {
        err.hint =
          'Run supabase/migrate_project_contact_team_contact_id.sql in Supabase SQL editor first.'
      }
      throw err
    }

    const existingByTeamContact = new Map((existing || []).map((row) => [row.team_contact_id, row.id]))

    for (const [teamContactId, rowId] of existingByTeamContact) {
      if (wanted.has(teamContactId)) {
        stats.projectSkipped += 1
        continue
      }
      const { error: delErr } = await sb.from('automatisor_project_contact').delete().eq('id', rowId)
      if (delErr) throw new Error(`Delete project_contact failed for ${teamContactId}: ${delErr.message}`)
      stats.projectRemoved += 1
    }

    for (const teamContactId of wanted) {
      if (existingByTeamContact.has(teamContactId)) continue
      const { error: insErr } = await sb.from('automatisor_project_contact').insert({
        project_id: link.project_id,
        team_id: teamId,
        account_id: link.account_id,
        team_contact_id: teamContactId,
      })
      if (insErr) {
        throw new Error(`Insert project_contact failed for ${teamContactId}: ${insErr.message}`)
      }
      stats.projectAdded += 1
    }
  }

  const [{ count: teamTotal }, { count: projectTotal }] = await Promise.all([
    sb.from('automatisor_team_contact').select('*', { count: 'exact', head: true }).eq('team_id', teamId),
    sb
      .from('automatisor_project_contact')
      .select('*', { count: 'exact', head: true })
      .eq('team_id', teamId),
  ])
  stats.teamContactsTotal = teamTotal
  stats.projectContactsTotal = projectTotal
  return stats
}

loadEnvLocal()

let sb
try {
  sb = createSupabaseClient()
} catch (err) {
  console.error(err.message)
  process.exit(1)
}

const { teamId: cliTeamId, allTeams } = parseCliArgs()

let teamIds
try {
  teamIds = allTeams ? await listAllTeamIds(sb) : [await resolveTeamId(sb, { cliTeamId })]
} catch (err) {
  console.error(err.message)
  process.exit(1)
}

if (!teamIds.length) {
  console.log('No teams found.')
  process.exit(0)
}

for (const teamId of teamIds) {
  console.log(`\nSyncing people join tables for team_id=${teamId}`)
  try {
    const stats = await syncTeamPeopleContacts(sb, teamId)
    console.log(JSON.stringify(stats, null, 2))
  } catch (err) {
    console.error(err.message)
    if (err.hint) console.error(`→ ${err.hint}`)
    process.exit(1)
  }
}

console.log('\nDone.')

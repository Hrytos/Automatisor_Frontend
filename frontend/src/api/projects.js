import { apiPost } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'
import { filterPeopleByDepartment, getTeamPlanContext, isAccountPeopleVisible } from '../plans/index.js'
import { normalizeIcpSegmentId } from './icp.js'
import { logoUrlForDomain } from '../utils/logo.js'

/** Secondary IFP-split campaigns (no icp_id column) — encoded in description. */
const IFP_SOURCE_DESC_RE = /^ifp_source:([0-9a-f-]{36})(?:\|(.*?))?$/i

export function encodeIcpSourceDescription(sourceIcpId, note = '') {
  const id = normalizeIcpSegmentId(sourceIcpId)
  if (!id) return String(note || '').trim()
  const noteTrim = String(note || '').trim()
  return noteTrim ? `ifp_source:${id}|${noteTrim}` : `ifp_source:${id}`
}

export function parseIcpSourceDescription(description) {
  const raw = String(description || '').trim()
  const match = raw.match(IFP_SOURCE_DESC_RE)
  if (!match) return null
  return {
    sourceIcpId: normalizeIcpSegmentId(match[1]),
    note: match[2] || '',
  }
}

/** Display + UI sync tag: primary icp_id or ifp_source description marker. */
export function resolveProjectIcpId(row) {
  const primary = normalizeIcpSegmentId(row?.icp_id ?? row?.icpId)
  if (primary) return primary
  return parseIcpSourceDescription(row?.description)?.sourceIcpId || null
}

/**
 * Prospect cohorts = projects for the active team, with membership counts.
 */
export async function listProjects(teamId) {
  const tid = teamId || (await getTeamId())
  const [bundle, plan] = await Promise.all([
    apiPost('/projects/list-bundle', { teamId: tid }),
    getTeamPlanContext(tid),
  ])
  const rows = bundle.projects || []
  if (!rows.length) return []
  const { accountRows, siteRows, contactRows } = bundle

  const countBy = (list) => {
    const map = new Map()
    for (const row of list || []) {
      map.set(row.project_id, (map.get(row.project_id) || 0) + 1)
    }
    return map
  }

  const acctCounts = countBy(accountRows)
  const siteCounts = countBy(siteRows)
  const contactCounts = countBy(contactRows)

  const accountIdsByProject = new Map()
  const accountOrderByProject = new Map()
  const cohortAccountIds = new Set()
  for (const row of accountRows) {
    if (!row.project_id || !row.account_id) continue
    cohortAccountIds.add(row.account_id)
    if (!accountIdsByProject.has(row.project_id)) accountIdsByProject.set(row.project_id, new Set())
    accountIdsByProject.get(row.project_id).add(row.account_id)
    if (!accountOrderByProject.has(row.project_id)) accountOrderByProject.set(row.project_id, [])
    const ordered = accountOrderByProject.get(row.project_id)
    if (!ordered.includes(row.account_id)) ordered.push(row.account_id)
  }

  const accountMetaById = new Map()
  for (const account of bundle.platformAccounts || []) {
    if (!account?.account_id) continue
    accountMetaById.set(account.account_id, {
      id: account.account_id,
      name: account.company_name || 'Account',
      logo: logoUrlForDomain(account.account_domain),
    })
  }

  const linkedAccountsForProject = (projectId) =>
    (accountOrderByProject.get(projectId) || [])
      .map((accountId) => accountMetaById.get(accountId))
      .filter(Boolean)

  const teamPeopleByAccount = new Map()
  const teamSitesByAccount = new Map()
  {
    const teamContacts = bundle.teamContacts || []
    const teamSites = bundle.teamSites || []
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
      linkedAccounts: linkedAccountsForProject(p.project_id),
      facilitiesActive,
      facilitiesTotal: Math.max(facilitiesActive, facilitiesTotalByProject.get(p.project_id) || facilitiesActive),
      peopleActive,
      peopleTotal: Math.max(peopleActive, peopleTotal),
      owner: p.owner_name || '—',
      description: p.description || '',
      icpId: resolveProjectIcpId(p),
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
  return apiPost('/projects/archive-project', { projectId: id, latestUpdate: formatProjectTimestamp() })
}

export async function updateCohortName(projectId, name) {
  const trimmed = String(name || '').trim()
  if (!projectId) throw new Error('Missing cohort id')
  if (!trimmed) throw new Error('Cohort name is required')
  return apiPost('/projects/update-cohort-name', {
    projectId,
    name: trimmed,
    latestUpdate: formatProjectTimestamp(),
  })
}

function mapProjectRow(data) {
  if (!data) return null
  return {
    id: data.project_id,
    projectId: data.project_id,
    teamId: data.team_id,
    name: data.name,
    status: data.status || 'Active',
    owner: data.owner_name || '—',
    description: data.description || '',
    icpId: resolveProjectIcpId(data),
    icpFitments: Array.isArray(data.icp_fitments) ? data.icp_fitments : [],
  }
}

export async function getProject(projectId) {
  return mapProjectRow(await apiPost('/projects/get-project', { projectId }))
}

/** icp_id → project_id for the active team (synced cohorts only). */
export async function listIcpLinkedProjectIds(teamId) {
  const tid = teamId || (await getTeamId())
  return (await apiPost('/projects/list-icp-linked-project-ids', { teamId: tid })) || {}
}

export async function getProjectByIcpId(icpId, teamId) {
  const tid = teamId || (await getTeamId())
  const id = String(icpId || '').trim()
  if (!id) return null
  return mapProjectRow(await apiPost('/projects/get-project-by-icp-id', { icpId: id, teamId: tid }))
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
  sourceIcpId,
  sites = [],
} = {}) {
  const trimmedName = String(name || '').trim()
  if (!trimmedName) throw new Error('Cohort name is required.')

  const tid = await getTeamId()
  const linkedIcpId = normalizeIcpSegmentId(icpId ?? icp_id)
  const secondaryIcpId = linkedIcpId ? null : normalizeIcpSegmentId(sourceIcpId)
  const fitments = [...new Set((icpFitments || []).map((value) => String(value || '').trim()).filter(Boolean))]
  const ids = [...new Set((accountIds || []).map((id) => String(id || '').trim()).filter(Boolean))]

  const created = await apiPost('/projects/create-project', {
    teamId: tid,
    name: trimmedName,
    accountIds: ids,
    ownerName: ownerName || null,
    icpId: linkedIcpId,
    icpFitments: fitments,
    sourceIcpId: secondaryIcpId,
    sites,
  })
  const projectId = created.projectId

  const rows = await listProjects(tid)
  const row = rows.find((p) => p.id === projectId)
  if (row) return row
  if (created.existing) return (await getProject(projectId)) || { id: projectId, projectId }
  return {
    id: projectId,
    projectId,
    name: trimmedName,
    status: 'Active',
    accounts: ids.length,
    facilitiesActive: 0,
    facilitiesTotal: 0,
    peopleActive: 0,
    peopleTotal: 0,
    owner: created.owner || '—',
    description: '',
    icpId: linkedIcpId || secondaryIcpId,
    icpFitments: linkedIcpId ? fitments : [],
  }
}

/**
 * Create Prospect campaign(s) from an IFP fitment selection.
 * When the plan allows only one account per project, creates one project per account
 * (first project retains icp_id for Qualify “Open campaign”; others are cohort-only links).
 */
export async function createSyncedCampaignsFromIfp({
  segmentName,
  icpId,
  icpFitments,
  scopedMatches,
} = {}) {
  const trimmedSegmentName = String(segmentName || '').trim()
  if (!trimmedSegmentName) throw new Error('Cohort name is required.')

  const linkedIcpId = normalizeIcpSegmentId(icpId)
  if (!linkedIcpId) {
    throw new Error('Ideal facility profile id is required to create a synced campaign.')
  }

  const {
    accountDisplayNameFromIcpMatches,
    groupIcpMatchesByAccount,
    icpMatchesToProjectSites,
  } = await import('./icp.js')

  const groups = groupIcpMatchesByAccount(scopedMatches)
  const accountIds = [...groups.keys()]
  if (!accountIds.length) {
    throw new Error('No accounts in the selected fitment levels.')
  }

  const tid = await getTeamId()
  const plan = await getTeamPlanContext(tid)
  const { getCampaignAccountsPerProjectLimit } = await import('../features/prospect/planCampaign.js')
  const perProjectLimit = getCampaignAccountsPerProjectLimit(plan)
  const splitPerAccount =
    perProjectLimit != null && perProjectLimit <= 1 && accountIds.length > 1

  if (!splitPerAccount) {
    const row = await createProject({
      name: trimmedSegmentName,
      accountIds,
      icpId: linkedIcpId,
      icpFitments,
      sites: icpMatchesToProjectSites(scopedMatches),
    })
    return { projects: [row], primaryId: row.id }
  }

  const sortedAccountIds = [...accountIds].sort((a, b) =>
    accountDisplayNameFromIcpMatches(groups.get(a), a).localeCompare(
      accountDisplayNameFromIcpMatches(groups.get(b), b),
    ),
  )

  const existingIcpProject = await getProjectByIcpId(linkedIcpId, tid)
  const projects = []

  for (let i = 0; i < sortedAccountIds.length; i++) {
    const accountId = sortedAccountIds[i]
    const accountMatches = groups.get(accountId) || []
    const accountLabel = accountDisplayNameFromIcpMatches(accountMatches, accountId)
    const name =
      sortedAccountIds.length === 1
        ? trimmedSegmentName
        : `${trimmedSegmentName} — ${accountLabel}`
    const linkIcpToProject = !existingIcpProject && i === 0

    const row = await createProject({
      name,
      accountIds: [accountId],
      icpId: linkIcpToProject ? linkedIcpId : undefined,
      icpFitments: linkIcpToProject ? icpFitments : undefined,
      sourceIcpId: linkIcpToProject ? undefined : linkedIcpId,
      sites: icpMatchesToProjectSites(accountMatches),
    })
    projects.push(row)
  }

  return { projects, primaryId: projects[0]?.id }
}

/**
 * Create a campaign from a fixed list of sites (Accounts and Facilities pages).
 * sites: [{ accountId, siteId? }]. A row without a siteId adds just the account.
 */
export async function createCampaignFromSites({ name, sites = [] } = {}) {
  const accountIds = [...new Set(sites.map((s) => String(s.accountId || '').trim()).filter(Boolean))]
  if (!accountIds.length) throw new Error('Pick at least one account.')
  return createProject({
    name,
    accountIds,
    sites: sites.filter((s) => s.accountId && s.siteId).map((s) => ({ accountId: s.accountId, siteId: s.siteId })),
  })
}

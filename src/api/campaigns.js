import { supabase } from '../lib/supabaseClient.js'
import { isSuperAdmin } from '../lib/superAdmin.js'
import {
  CAMPAIGN_STATUS,
  getCampaignContextAccountId,
  indexCampaignsByAccountId,
  mergeCampaignMetadata,
  summarizeCohortCampaigns,
} from '../lib/campaignBuilderState.js'

export { indexCampaignsByAccountId, summarizeCohortCampaigns }

export async function getTeamMembersForTeam(teamId) {
  return loadTeamMembers(teamId)
}

const TEAM_AVATAR_COLORS = ['#fa8c16', '#4C6FFF', '#13c2c2', '#eb2f96', '#722ed1', '#52c41a']

function formatCampaignTimestamp(date = new Date()) {
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function asTags(raw) {
  if (Array.isArray(raw)) return raw.map(String).filter(Boolean)
  return []
}

function displayName(user) {
  return (
    user?.full_name ||
    [user?.first_name, user?.last_name].filter(Boolean).join(' ') ||
    user?.email ||
    'Member'
  )
}

async function loadTeamMembers(teamId) {
  if (!teamId) return { teamName: '', team: [] }

  const [{ data: teamRow }, { data: members, error: memErr }] = await Promise.all([
    supabase.from('automatisor_team').select('name').eq('team_id', teamId).maybeSingle(),
    supabase.from('automatisor_team_member').select('user_id').eq('team_id', teamId),
  ])

  if (memErr || !members?.length) {
    const teamName = teamRow?.name || ''
    return {
      teamName,
      team: teamName
        ? [{ name: teamName, label: teamName.charAt(0).toUpperCase(), background: '#fa8c16', color: '#fff' }]
        : [],
    }
  }

  const userIds = members.map((m) => m.user_id).filter(Boolean)
  const { data: users } = await supabase
    .from('automatisor_user')
    .select('user_id, full_name, first_name, last_name, email')
    .in('user_id', userIds)

  const visibleUsers = (users || []).filter((user) => !isSuperAdmin(user.user_id))
  const team = visibleUsers.map((user, i) => {
    const name = displayName(user)
    return {
      userId: user.user_id,
      name,
      label: name.charAt(0).toUpperCase(),
      background: TEAM_AVATAR_COLORS[i % TEAM_AVATAR_COLORS.length],
      color: '#fff',
    }
  })

  let teamName = teamRow?.name || ''
  if (!String(teamName).trim() && team.length) {
    teamName = team.map((member) => member.name).filter(Boolean).join(', ')
  }
  return { teamName, team }
}

function campaignDisplayName(campaignName, projectName) {
  const campaign = String(campaignName || '').trim()
  const project = String(projectName || '').trim()
  if (project && (!campaign || /^campaign$/i.test(campaign))) return project
  return campaign || project || 'Cohort'
}

function mapCampaignRow(data, projectId, { teamName = '', team = [], projectName = '' } = {}) {
  if (!data) {
    return {
      campaignId: null,
      projectId,
      name: campaignDisplayName('', projectName),
      status: CAMPAIGN_STATUS.ACTIVE,
      tags: [],
      teamName,
      team,
      startedOn: null,
      latestUpdate: '',
      goal: '',
      messagingContent: {},
      campaignSequence: [],
      sequenceSelection: null,
      engagementHeatmap: null,
      metadata: {},
    }
  }

  return {
    campaignId: data.campaign_id,
    projectId: data.project_id,
    teamId: data.team_id,
    name: campaignDisplayName(data.name, projectName),
    status: data.status || CAMPAIGN_STATUS.ACTIVE,
    tags: asTags(data.tags),
    teamName,
    team,
    startedOn: data.started_on,
    latestUpdate: data.latest_update || '',
    goal: data.goal || '',
    messagingContent: data.messaging_content || {},
    campaignSequence: Array.isArray(data.campaign_sequence) ? data.campaign_sequence : data.campaign_sequence || [],
    sequenceSelection: data.sequence_selection,
    engagementHeatmap: data.engagement_heatmap,
    metadata: data.metadata && typeof data.metadata === 'object' ? data.metadata : {},
  }
}

const CAMPAIGN_SELECT =
  'campaign_id, project_id, team_id, name, status, goal, messaging_content, campaign_sequence, sequence_selection, engagement_heatmap, tags, started_on, latest_update, metadata'

const projectContextCache = new Map()

async function loadProjectContextUncached(projectId) {
  const { data: project } = await supabase
    .from('automatisor_project')
    .select('name, created_at, team_id, owner_name')
    .eq('project_id', projectId)
    .maybeSingle()
  const projectName = project?.name || ''
  const teamId = project?.team_id
  let { teamName, team } = await loadTeamMembers(teamId)
  if (!String(teamName).trim()) {
    const owner = String(project?.owner_name || '').trim()
    if (owner && owner !== '—') teamName = owner
  }
  const startedOn = project?.created_at ? String(project.created_at).slice(0, 10) : null
  const latestUpdate = projectName ? `Cohort "${projectName}" created` : 'Cohort created'
  return { projectId, projectName, teamId, teamName, team, startedOn, latestUpdate }
}

async function loadProjectContext(projectId) {
  if (!projectId) return loadProjectContextUncached(projectId)
  if (projectContextCache.has(projectId)) {
    return projectContextCache.get(projectId)
  }
  const context = await loadProjectContextUncached(projectId)
  projectContextCache.set(projectId, context)
  return context
}

/** Call when cohort name/team display must refresh (e.g. after rename). */
export function invalidateProjectCampaignContext(projectId) {
  if (projectId) projectContextCache.delete(projectId)
}

/** Cohort card header fields (team, dates) independent of campaign rows. */
export async function getCohortHeaderContext(projectId) {
  if (!projectId) {
    return {
      projectId: null,
      projectName: '',
      teamId: null,
      teamName: '',
      team: [],
      startedOn: null,
      latestUpdate: '',
    }
  }
  return loadProjectContext(projectId)
}

function applyProjectDefaults(mapped, { startedOn, latestUpdate } = {}) {
  if (!mapped.startedOn && startedOn) mapped.startedOn = startedOn
  if (!mapped.latestUpdate && latestUpdate) mapped.latestUpdate = latestUpdate
  return mapped
}

async function fetchCampaignRows(projectId) {
  const { data, error } = await supabase
    .from('automatisor_campaign')
    .select(CAMPAIGN_SELECT)
    .eq('project_id', projectId)
    .order('created_at', { ascending: true })

  if (error) throw new Error(`Failed to load campaigns: ${error.message}`)
  return data || []
}

function mapCampaignRows(rows, projectId, context) {
  return rows.map((row) =>
    applyProjectDefaults(mapCampaignRow(row, projectId, context), context),
  )
}

/** All campaign rows for a cohort (one per account once started). */
export async function listCampaignsForProject(projectId) {
  if (!projectId) return []
  const context = await loadProjectContext(projectId)
  const rows = await fetchCampaignRows(projectId)
  return mapCampaignRows(rows, projectId, context)
}

/**
 * Campaign row for a specific account in a cohort.
 * Returns an empty shell when no row exists yet.
 */
export async function getCampaignForProjectAccount(projectId, accountId) {
  if (!projectId || !accountId) return mapCampaignRow(null, projectId)

  const context = await loadProjectContext(projectId)
  const rows = await fetchCampaignRows(projectId)
  const mapped = mapCampaignRows(rows, projectId, context)
  const match = mapped.find((c) => String(getCampaignContextAccountId(c) || '') === String(accountId))
  if (match) return match

  // Legacy: single cohort row without contextAccountId — assign to this account on read.
  const legacy = mapped.find((c) => !getCampaignContextAccountId(c))
  if (legacy && mapped.length === 1) {
    return {
      ...legacy,
      metadata: mergeCampaignMetadata(legacy.metadata, {
        builder: { contextAccountId: accountId },
      }),
    }
  }

  return applyProjectDefaults(mapCampaignRow(null, projectId, context), context)
}

/** @deprecated Use getCampaignForProjectAccount or summarizeCohortCampaigns. */
export async function getCampaignForProject(projectId) {
  if (!projectId) return mapCampaignRow(null, projectId)
  const context = await loadProjectContext(projectId)
  const campaigns = await listCampaignsForProject(projectId)
  if (!campaigns.length) {
    return applyProjectDefaults(mapCampaignRow(null, projectId, context), context)
  }
  return summarizeCohortCampaigns(campaigns, { projectName: context.projectName })
}

export async function ensureCampaignForProjectAccount(projectId, accountId, { cohortName } = {}) {
  if (!projectId) throw new Error('Open a cohort to use campaign fields')
  if (!accountId) throw new Error('Select an account to start a campaign')

  const existing = await getCampaignForProjectAccount(projectId, accountId)
  if (existing.campaignId) {
    const contextId = getCampaignContextAccountId(existing)
    if (!contextId) {
      return patchCampaignForProjectAccount(
        projectId,
        accountId,
        { metadata: { builder: { contextAccountId: accountId } } },
        { knownCampaign: existing },
      )
    }
    return existing
  }

  const { getTeamId } = await import('../lib/teamId.js')
  const teamId = await getTeamId()
  const context = await loadProjectContext(projectId)
  const today = new Date().toISOString().slice(0, 10)

  let name = String(cohortName || context.projectName || '').trim()
  const latestUpdate = name ? `Campaign started for cohort "${name}"` : 'Campaign started'

  const { data, error } = await supabase
    .from('automatisor_campaign')
    .insert({
      project_id: projectId,
      team_id: teamId,
      name: name || 'Campaign',
      status: CAMPAIGN_STATUS.ACTIVE,
      goal: '',
      messaging_content: {},
      campaign_sequence: [],
      sequence_selection: { min: 3, max: 5 },
      metadata: { builder: { contextAccountId: accountId } },
      started_on: today,
      latest_update: latestUpdate,
    })
    .select(CAMPAIGN_SELECT)
    .single()

  if (error) throw new Error(`Failed to create campaign: ${error.message}`)

  return applyProjectDefaults(mapCampaignRow(data, projectId, context), context)
}

/** Ensures at least one campaign shell exists (legacy cohort create). Prefer per-account rows. */
export async function ensureCampaignForProject(projectId, { cohortName } = {}) {
  if (!projectId) throw new Error('Open a cohort to use campaign fields')
  const campaigns = await listCampaignsForProject(projectId)
  const context = await loadProjectContext(projectId)
  if (campaigns.length) {
    return summarizeCohortCampaigns(campaigns, {
      projectName: cohortName || context.projectName,
      cohortContext: context,
    })
  }
  return applyProjectDefaults(mapCampaignRow(null, projectId, context), context)
}

/** Archive the per-account campaign row in this cohort (creates an archived shell if none exists). */
export async function archiveCampaignForProjectAccount(projectId, accountId) {
  const campaign = await getCampaignForProjectAccount(projectId, accountId)
  if (campaign.status === CAMPAIGN_STATUS.ARCHIVED) {
    return campaign
  }

  const latestUpdate = `Campaign archived · ${formatCampaignTimestamp()}`

  if (!campaign.campaignId) {
    const { getTeamId } = await import('../lib/teamId.js')
    const teamId = await getTeamId()
    const context = await loadProjectContext(projectId)
    const today = new Date().toISOString().slice(0, 10)
    const name = String(context.projectName || '').trim() || 'Campaign'

    const { data, error } = await supabase
      .from('automatisor_campaign')
      .insert({
        project_id: projectId,
        team_id: teamId,
        name,
        status: CAMPAIGN_STATUS.ARCHIVED,
        goal: '',
        messaging_content: {},
        campaign_sequence: [],
        sequence_selection: { min: 3, max: 5 },
        metadata: { builder: { contextAccountId: accountId } },
        started_on: today,
        latest_update: latestUpdate,
      })
      .select(CAMPAIGN_SELECT)
      .single()

    if (error) throw new Error(`Failed to archive campaign: ${error.message}`)
    return applyProjectDefaults(mapCampaignRow(data, projectId, context), context)
  }

  return patchCampaignForProjectAccount(
    projectId,
    accountId,
    { status: CAMPAIGN_STATUS.ARCHIVED, latest_update: latestUpdate },
    { knownCampaign: campaign },
  )
}

export async function patchCampaignForProjectAccount(projectId, accountId, patch, options = {}) {
  const campaign = options.knownCampaign?.campaignId
    ? options.knownCampaign
    : await ensureCampaignForProjectAccount(projectId, accountId)
  const mapped = {}
  if (patch.goal !== undefined) mapped.goal = String(patch.goal || '')
  if (patch.messaging_content !== undefined) mapped.messaging_content = patch.messaging_content
  if (patch.campaign_sequence !== undefined) mapped.campaign_sequence = patch.campaign_sequence
  if (patch.sequence_selection !== undefined) mapped.sequence_selection = patch.sequence_selection
  if (patch.status !== undefined) mapped.status = patch.status
  if (patch.started_on !== undefined) mapped.started_on = patch.started_on
  if (patch.metadata !== undefined) {
    mapped.metadata = mergeCampaignMetadata(campaign.metadata, patch.metadata)
    if (!getCampaignContextAccountId({ metadata: mapped.metadata })) {
      mapped.metadata = mergeCampaignMetadata(mapped.metadata, {
        builder: { contextAccountId: accountId },
      })
    }
  }
  if (patch.latest_update !== undefined) {
    mapped.latest_update = patch.latest_update
  } else {
    mapped.latest_update = formatCampaignTimestamp()
  }

  const { error } = await supabase
    .from('automatisor_campaign')
    .update(mapped)
    .eq('campaign_id', campaign.campaignId)
  if (error) throw new Error(`Failed to update campaign: ${error.message}`)

  return {
    ...campaign,
    goal: mapped.goal !== undefined ? mapped.goal : campaign.goal,
    messagingContent: mapped.messaging_content !== undefined ? mapped.messaging_content : campaign.messagingContent,
    campaignSequence:
      mapped.campaign_sequence !== undefined ? mapped.campaign_sequence : campaign.campaignSequence,
    sequenceSelection:
      mapped.sequence_selection !== undefined ? mapped.sequence_selection : campaign.sequenceSelection,
    status: mapped.status !== undefined ? mapped.status : campaign.status,
    startedOn: mapped.started_on !== undefined ? mapped.started_on : campaign.startedOn,
    metadata: mapped.metadata !== undefined ? mapped.metadata : campaign.metadata,
    latestUpdate: mapped.latest_update,
  }
}

/** @deprecated Use patchCampaignForProjectAccount. */
export async function patchCampaignForProject(projectId, patch) {
  const accountId = patch.metadata?.builder?.contextAccountId
  if (accountId) return patchCampaignForProjectAccount(projectId, accountId, patch)

  const campaigns = await listCampaignsForProject(projectId)
  const first = campaigns[0]
  if (first) {
    const aid = getCampaignContextAccountId(first)
    if (aid) return patchCampaignForProjectAccount(projectId, aid, patch)
  }

  throw new Error('Specify an account to update this cohort campaign')
}

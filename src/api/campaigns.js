import { supabase } from '../lib/supabaseClient.js'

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

  const team = (users || []).map((user, i) => {
    const name = displayName(user)
    return {
      name,
      label: name.charAt(0).toUpperCase(),
      background: TEAM_AVATAR_COLORS[i % TEAM_AVATAR_COLORS.length],
      color: '#fff',
    }
  })

  return { teamName: teamRow?.name || '', team }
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
      status: 'Active',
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
    }
  }

  return {
    campaignId: data.campaign_id,
    projectId: data.project_id,
    teamId: data.team_id,
    name: campaignDisplayName(data.name, projectName),
    status: data.status || 'Active',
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
  }
}

const CAMPAIGN_SELECT =
  'campaign_id, project_id, team_id, name, status, goal, messaging_content, campaign_sequence, sequence_selection, engagement_heatmap, tags, started_on, latest_update'

/**
 * Campaign card payload for a project (goal/messaging/sequence live here).
 */
export async function getCampaignForProject(projectId) {
  if (!projectId) return mapCampaignRow(null, projectId)

  const { data, error } = await supabase
    .from('automatisor_campaign')
    .select(CAMPAIGN_SELECT)
    .eq('project_id', projectId)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle()

  if (error) throw new Error(`Failed to load campaign: ${error.message}`)

  const { data: project } = await supabase
    .from('automatisor_project')
    .select('name, created_at, team_id')
    .eq('project_id', projectId)
    .maybeSingle()
  const projectName = project?.name || ''
  const teamId = data?.team_id || project?.team_id
  const { teamName, team } = await loadTeamMembers(teamId)

  let startedOn = data?.started_on || null
  if (!startedOn && project?.created_at) {
    startedOn = String(project.created_at).slice(0, 10)
  }
  let latestUpdate = data?.latest_update || ''
  if (!latestUpdate) {
    latestUpdate = projectName ? `Cohort "${projectName}" created` : 'Cohort created'
  }

  const mapped = mapCampaignRow(
    data ? { ...data, started_on: startedOn, latest_update: latestUpdate } : null,
    projectId,
    { teamName, team, projectName },
  )
  if (!data) {
    mapped.startedOn = startedOn
    mapped.latestUpdate = latestUpdate
  }
  return mapped
}

export async function ensureCampaignForProject(projectId, { cohortName } = {}) {
  if (!projectId) throw new Error('Open a cohort to use campaign fields')

  const existing = await getCampaignForProject(projectId)
  if (existing.campaignId) return existing

  const { getTeamId } = await import('../lib/teamId.js')
  const teamId = await getTeamId()
  const today = new Date().toISOString().slice(0, 10)

  let name = String(cohortName || '').trim()
  if (!name) {
    const { data: project } = await supabase
      .from('automatisor_project')
      .select('name')
      .eq('project_id', projectId)
      .maybeSingle()
    name = String(project?.name || '').trim()
  }
  const latestUpdate = name ? `Cohort "${name}" created` : 'Cohort created'

  const { data, error } = await supabase
    .from('automatisor_campaign')
    .insert({
      project_id: projectId,
      team_id: teamId,
      name: name || 'Cohort',
      status: 'Active',
      goal: '',
      messaging_content: {},
      campaign_sequence: [],
      sequence_selection: { min: 3, max: 5 },
      started_on: today,
      latest_update: latestUpdate,
    })
    .select(CAMPAIGN_SELECT)
    .single()

  if (error) throw new Error(`Failed to create campaign: ${error.message}`)

  const { teamName, team } = await loadTeamMembers(teamId)
  return mapCampaignRow(data, projectId, { teamName, team, projectName: name })
}

export async function patchCampaignForProject(projectId, patch) {
  const campaign = await ensureCampaignForProject(projectId)
  const mapped = {}
  if (patch.goal !== undefined) mapped.goal = String(patch.goal || '')
  if (patch.messaging_content !== undefined) mapped.messaging_content = patch.messaging_content
  if (patch.campaign_sequence !== undefined) mapped.campaign_sequence = patch.campaign_sequence
  if (patch.sequence_selection !== undefined) mapped.sequence_selection = patch.sequence_selection
  if (patch.status !== undefined) mapped.status = patch.status
  mapped.latest_update = formatCampaignTimestamp()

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
    latestUpdate: mapped.latest_update,
  }
}

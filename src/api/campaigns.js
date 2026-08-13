import { supabase } from '../lib/supabaseClient.js'

function asTags(raw) {
  if (Array.isArray(raw)) return raw.map(String).filter(Boolean)
  return []
}

function mapCampaignRow(data, projectId) {
  if (!data) {
    return {
      campaignId: null,
      projectId,
      name: 'Campaign',
      status: 'Active',
      tags: [],
      team: [],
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
    name: data.name,
    status: data.status || 'Active',
    tags: asTags(data.tags),
    team: [],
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
  return mapCampaignRow(data, projectId)
}

export async function ensureCampaignForProject(projectId) {
  if (!projectId) throw new Error('Open a cohort to use campaign fields')

  const existing = await getCampaignForProject(projectId)
  if (existing.campaignId) return existing

  const { getTeamId } = await import('../lib/teamId.js')
  const teamId = await getTeamId()
  const { data, error } = await supabase
    .from('automatisor_campaign')
    .insert({
      project_id: projectId,
      team_id: teamId,
      name: 'Campaign',
      status: 'Active',
      goal: '',
      messaging_content: {},
      campaign_sequence: [],
      sequence_selection: { min: 3, max: 5 },
    })
    .select(CAMPAIGN_SELECT)
    .single()

  if (error) throw new Error(`Failed to create campaign: ${error.message}`)
  return mapCampaignRow(data, projectId)
}

export async function patchCampaignForProject(projectId, patch) {
  const campaign = await ensureCampaignForProject(projectId)
  const mapped = {}
  if (patch.goal !== undefined) mapped.goal = String(patch.goal || '')
  if (patch.messaging_content !== undefined) mapped.messaging_content = patch.messaging_content
  if (patch.campaign_sequence !== undefined) mapped.campaign_sequence = patch.campaign_sequence
  if (patch.sequence_selection !== undefined) mapped.sequence_selection = patch.sequence_selection
  if (patch.status !== undefined) mapped.status = patch.status
  mapped.latest_update = new Date().toISOString()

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

import { supabase } from '../lib/supabaseClient.js'

function asTags(raw) {
  if (Array.isArray(raw)) return raw.map(String).filter(Boolean)
  return []
}

/**
 * Campaign card payload for a project (goal/messaging/sequence live here).
 */
export async function getCampaignForProject(projectId) {
  const { data, error } = await supabase
    .from('automatisor_campaign')
    .select(
      'campaign_id, project_id, team_id, name, status, goal, messaging_content, campaign_sequence, sequence_selection, engagement_heatmap, tags, started_on, latest_update',
    )
    .eq('project_id', projectId)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle()

  if (error) throw new Error(`Failed to load campaign: ${error.message}`)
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
    team: [], // avatars later from team_member → user
    startedOn: data.started_on,
    latestUpdate: data.latest_update || '',
    goal: data.goal || '',
    messagingContent: data.messaging_content || {},
    campaignSequence: Array.isArray(data.campaign_sequence) ? data.campaign_sequence : [],
    sequenceSelection: data.sequence_selection,
    engagementHeatmap: data.engagement_heatmap,
  }
}

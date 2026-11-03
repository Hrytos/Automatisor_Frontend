import { apiPost } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'
import { getSelectedWorkspace } from '../lib/workspaceContext.js'

/** Super-admin org picker: find/create org + Default team (trial), seed portfolio when new team. */
export async function provisionOrgTeamForSuperAdmin({
  companyDomain,
  companyName = '',
  teamName = 'Default',
}) {
  return apiPost('/admin/provision-team', {
    companyDomain: String(companyDomain || '').trim(),
    companyName: String(companyName || '').trim(),
    teamName: String(teamName || 'Default').trim() || 'Default',
  })
}

export async function listOrgsForSuperAdmin() {
  return (await apiPost('/workspace/list-orgs-for-super-admin')) || []
}

/** Teams for one org, with the earliest member as the person who created the team. */
export async function listTeamsForOrg(orgId) {
  return (await apiPost('/workspace/list-teams-for-org', { orgId })) || []
}

/**
 * Seller display name for campaigns and messaging — org behind the active team,
 * not solution product names.
 */
export async function getOrgCompanyNameForActiveTeam() {
  const teamId = await getTeamId()
  return apiPost('/workspace/get-org-company-name-for-active-team', {
    teamId,
    workspaceOrgName: getSelectedWorkspace()?.orgName || null,
  })
}

/** Sidebar / nav id for the Prospect area */
export const PROSPECT_NAV_ID = 'prospect'

/** Per-department formulate + messaging cards (advanced personalisation). */
export const CAMPAIGN_DEPARTMENT_MESSAGING_ENABLED = false

/** Outbound launch via in-app mailbox integration. */
export const CAMPAIGN_OUTBOUND_LAUNCH_ENABLED = true

export const CAMPAIGN_LAUNCH_UNAVAILABLE_TOOLTIP =
  'Campaign launch will be available once mailbox integration is enabled.'

export const CAMPAIGN_GENERIC_SCOPE_TOOLTIP =
  'One message and sequence applies to all departments and seniorities.'

export function isDepartmentMessagingFormulationEnabled() {
  return CAMPAIGN_DEPARTMENT_MESSAGING_ENABLED
}

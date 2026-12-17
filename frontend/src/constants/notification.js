/** Inbox event kinds. Add a new string when a feature starts writing notifications. */
export const NOTIFICATION_KIND = {
  CHAT_SHARED: 'chat.shared',
  TEAM_INVITE_ACCEPTED: 'team.invite_accepted',
  CAMPAIGN_CREATED: 'campaign.created',
  CAMPAIGN_LAUNCHED: 'campaign.launched',
  CAMPAIGN_RECIPIENT_ADDED: 'campaign.recipient_added',
  CAMPAIGN_REPLY: 'campaign.reply_received',
  // Written by a database trigger when a site report's report_ready turns true
  // (scripts/migrate_research_ready_notification.sql).
  SITE_REPORT_READY: 'research.site_ready',
}

/** In-app links only. Rejects protocol-relative and absolute URLs. */
export function safeAppHref(href) {
  const value = String(href || '').trim()
  if (!value.startsWith('/') || value.startsWith('//')) return ''
  return value
}

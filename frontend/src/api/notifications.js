import { apiPost } from '../lib/apiClient.js'
import { supabase } from '../lib/supabaseClient.js'
import { getTeamId } from '../lib/teamId.js'

export async function listNotifications() {
  const teamId = await getTeamId()
  return (await apiPost('/notifications/list-notifications', { teamId })) || []
}

export async function countUnreadNotifications() {
  const teamId = await getTeamId()
  return (await apiPost('/notifications/count-unread-notifications', { teamId })) || 0
}

export async function markNotificationRead(notificationId) {
  await apiPost('/notifications/mark-notification-read', { notificationId })
}

export async function markAllNotificationsRead() {
  const teamId = await getTeamId()
  await apiPost('/notifications/mark-all-notifications-read', { teamId })
}

/**
 * Live inserts and read-receipts for the signed-in user. Supabase Realtime only signals
 * a change; callers re-read the list through the API.
 * Returns an unsubscribe function. No-ops when the user id is missing.
 */
export function subscribeToNotifications(userId, onChange) {
  const id = String(userId || '').trim()
  if (!id) return () => {}

  const channel = supabase
    .channel(`notifications:${id}`)
    .on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'automatisor_notification',
        filter: `recipient_user_id=eq.${id}`,
      },
      () => onChange(),
    )
    .subscribe()

  return () => {
    supabase.removeChannel(channel)
  }
}

import { supabase } from '../lib/supabaseClient.js'
import { getCurrentAbmUser } from '../lib/abmUser.js'
import { getTeamId } from '../lib/teamId.js'
import { safeAppHref } from '../constants/notification.js'

const LIST_LIMIT = 30

const LIST_COLUMNS =
  'notification_id, team_id, actor_user_id, kind, title, body, href, payload, read_at, created_at'

function isMissingNotificationSetup(error) {
  const message = String(error?.message || '')
  return /automatisor_notification|mark_notification_read|mark_all_notifications_read/i.test(message)
    && /does not exist|schema cache|could not find the function/i.test(message)
}

function setupError() {
  return new Error(
    'Notifications are not set up yet. Run npm run migrate:automatisor-notification.',
  )
}

function mapRow(row) {
  return {
    id: row.notification_id,
    teamId: row.team_id,
    actorUserId: row.actor_user_id,
    kind: row.kind,
    title: row.title,
    body: row.body || '',
    href: safeAppHref(row.href),
    payload: row.payload && typeof row.payload === 'object' ? row.payload : {},
    readAt: row.read_at,
    createdAt: row.created_at,
    unread: !row.read_at,
  }
}

async function inboxScope() {
  const user = await getCurrentAbmUser()
  if (!user?.user_id) throw new Error('Not signed in.')
  const teamId = await getTeamId()
  return { userId: user.user_id, teamId }
}

export async function listNotifications() {
  const { userId, teamId } = await inboxScope()
  const { data, error } = await supabase
    .from('automatisor_notification')
    .select(LIST_COLUMNS)
    .eq('recipient_user_id', userId)
    .eq('team_id', teamId)
    .order('created_at', { ascending: false })
    .limit(LIST_LIMIT)

  if (error) {
    if (isMissingNotificationSetup(error)) throw setupError()
    throw new Error(error.message)
  }
  return (data || []).map(mapRow)
}

export async function countUnreadNotifications() {
  const { userId, teamId } = await inboxScope()
  const { count, error } = await supabase
    .from('automatisor_notification')
    .select('notification_id', { count: 'exact', head: true })
    .eq('recipient_user_id', userId)
    .eq('team_id', teamId)
    .is('read_at', null)

  if (error) {
    if (isMissingNotificationSetup(error)) throw setupError()
    throw new Error(error.message)
  }
  return count || 0
}

export async function markNotificationRead(notificationId) {
  const { error } = await supabase.rpc('mark_notification_read', {
    p_notification_id: notificationId,
  })
  if (error) {
    if (isMissingNotificationSetup(error)) throw setupError()
    throw new Error(error.message)
  }
}

export async function markAllNotificationsRead() {
  const { teamId } = await inboxScope()
  const { error } = await supabase.rpc('mark_all_notifications_read', {
    p_team_id: teamId,
  })
  if (error) {
    if (isMissingNotificationSetup(error)) throw setupError()
    throw new Error(error.message)
  }
}

/**
 * Live inserts and read-receipts for the signed-in user.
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

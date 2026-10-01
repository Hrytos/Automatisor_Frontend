const SESSION_META_ROLE = 'session_meta'

export function publicChatMessages(messages) {
  return (Array.isArray(messages) ? messages : []).filter((msg) => msg?.role !== SESSION_META_ROLE)
}

/**
 * Sessions a solution change should freeze.
 * Empty threads and rows already archived are left alone.
 */
export function selectSessionsToArchive(rows) {
  return (rows || []).filter(
    (row) => row && !row.archived_at && publicChatMessages(row.messages).length > 0,
  )
}

/** The live thread is the one that is still writable. */
export function liveSessionRows(rows) {
  return (rows || []).filter((row) => row && !row.archived_at)
}

const STORAGE_PREFIX = 'abm:ask-archive-hint:'

export function archiveHintStorageKey(accountId, contextScope, topic, topicRef, archivedSessions) {
  const fp = (archivedSessions || [])
    .map((s) => s.sessionId)
    .filter(Boolean)
    .sort()
    .join(',')
  return `${STORAGE_PREFIX}${accountId}|${contextScope}|${topic}|${topicRef || ''}|${fp}`
}

export function isArchiveHintSeen(key) {
  if (!key || typeof localStorage === 'undefined') return true
  try {
    return localStorage.getItem(key) === '1'
  } catch {
    return true
  }
}

export function markArchiveHintSeen(key) {
  if (!key || typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(key, '1')
  } catch {
    /* ignore quota / private mode */
  }
}

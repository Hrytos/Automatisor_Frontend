/**
 * Which chatbot rows a solution change archives, and which stay live.
 * Run: node scripts/test-chat-archive.mjs
 */
import { liveSessionRows, publicChatMessages, selectSessionsToArchive } from '../frontend/src/lib/chatArchive.js'

let failed = 0

function ok(label, condition) {
  if (condition) {
    console.log(`ok  ${label}`)
    return
  }
  failed += 1
  console.error(`FAIL ${label}`)
}

const filled = {
  session_id: 'filled',
  archived_at: null,
  messages: [{ role: 'user', content: 'Why this site?' }],
}
const empty = { session_id: 'empty', archived_at: null, messages: [] }
const metaOnly = {
  session_id: 'meta',
  archived_at: null,
  messages: [{ role: 'session_meta', content: 'hidden' }],
}
const already = {
  session_id: 'old',
  archived_at: '2026-01-01T00:00:00.000Z',
  messages: [{ role: 'user', content: 'older' }],
}

const picked = selectSessionsToArchive([filled, empty, metaOnly, already, null])
ok('archives a thread that has messages', picked.length === 1 && picked[0].session_id === 'filled')
ok('skips an empty thread', !picked.some((row) => row.session_id === 'empty'))
ok('skips a session_meta-only thread', publicChatMessages(metaOnly.messages).length === 0)
ok('skips a thread that is already archived', !picked.some((row) => row.session_id === 'old'))

const live = liveSessionRows([filled, already])
ok('live lookup ignores archived rows', live.length === 1 && live[0].session_id === 'filled')

if (failed) {
  console.error(`\n${failed} failed`)
  process.exit(1)
}
console.log('\nall passed')

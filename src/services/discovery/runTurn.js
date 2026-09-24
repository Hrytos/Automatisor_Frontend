import { answer, resultMetadata } from './chat.js'
import {
  appendMessages,
  findOrCreateDiscoverySession,
  getSessionMessages,
} from '../../api/discoveryChat.js'

/**
 * One geo-discovery chat turn: load session history, run pipeline, persist messages.
 */
export async function runDiscoveryTurn({
  sessionId = '',
  query,
  addressOverride = '',
  onProgress,
} = {}) {
  const text = String(query || '').trim()
  if (!text) throw new Error('Missing query.')

  const sid = await findOrCreateDiscoverySession({ sessionId })
  const history = await getSessionMessages(sid)

  const result = await answer(text, {
    address: addressOverride,
    history,
    onProgress,
  })

  const metadata = resultMetadata(result)
  const now = new Date().toISOString()
  await appendMessages(sid, [
    { role: 'user', content: text, created_at: now },
    {
      role: 'assistant',
      content: result.text,
      created_at: now,
      ...(metadata ? { metadata } : {}),
    },
  ])

  return { ...result, sessionId: sid }
}

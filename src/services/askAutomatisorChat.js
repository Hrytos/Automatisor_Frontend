import { getAskContext } from '../api/askContext.js'
import { findOrCreateSignalSession, getSessionMessages, appendMessages } from '../api/abmChat.js'
import systemPromptTemplate from '../prompts/ask-automatisor.md?raw'

const MODEL = 'gpt-4o-mini'
const MAX_HISTORY = 20

const SCOPE_LABEL = {
  account: 'Account level',
  oconomowoc: 'Site: Oconomowoc (1100 Valley Rd)',
  indianapolis: 'Site: Indianapolis (7551 W Morris St)',
}

function getApiKey() {
  const key = import.meta.env.VITE_OPENAI_API_KEY
  if (!key) throw new Error('Missing VITE_OPENAI_API_KEY in .env.local (restart Vite after adding it)')
  return key
}

/**
 * Flatten a context tier (report_context_high / report_context_all) into
 * a compact list of { section, label, value, description } records.
 * Handles both key_value tables and group tables.
 */
function flattenContextTier(tier) {
  if (!tier || typeof tier !== 'object') return []
  const results = []

  const sections = Array.isArray(tier.sections) ? tier.sections : []
  for (const section of sections) {
    const sectionTitle = section.section_title || section.section_id || ''
    const items = Array.isArray(section.items) ? section.items : []

    for (const item of items) {
      const itemTitle = item.title || item.id || ''
      const label = [sectionTitle, itemTitle].filter(Boolean).join(' › ')

      if (item.table_type === 'group' && Array.isArray(item.tables)) {
        for (const table of item.tables) {
          const tableLabel = [label, table.title || table.id || ''].filter(Boolean).join(' › ')
          for (const row of Array.isArray(table.rows) ? table.rows : []) {
            if (row.value) {
              results.push({
                section: tableLabel,
                label: row.label || row.field || '',
                value: row.value,
                description: row.description || '',
              })
            }
          }
        }
      } else {
        for (const row of Array.isArray(item.rows) ? item.rows : []) {
          if (row.value) {
            results.push({
              section: label,
              label: row.label || row.field || '',
              value: row.value,
              description: row.description || '',
            })
          }
        }
      }
    }
  }
  return results
}

/**
 * Serialize a context tier to a compact string for the prompt.
 * Flattens the nested sections/items/rows into readable bullet lines.
 */
function serializeContextTier(tier) {
  if (!tier || (typeof tier === 'object' && Object.keys(tier).length === 0)) {
    return '(no data)'
  }
  const rows = flattenContextTier(tier)
  if (!rows.length) {
    // Fallback: raw compact JSON if structure is non-standard
    return JSON.stringify(tier, null, 0)
  }
  return rows
    .map((r) => {
      const desc = r.description ? ` — ${r.description.slice(0, 200)}` : ''
      return `[${r.section}] ${r.label}: ${r.value}${desc}`
    })
    .join('\n')
}

function buildSystemPrompt(contextData, signalMeta, scope) {
  const highStr = serializeContextTier(contextData.high)
  const allStr = serializeContextTier(contextData.all)

  const focusSignal = signalMeta?.signal
    ? `${signalMeta.signal}${signalMeta.description ? ` — ${signalMeta.description}` : ''}`
    : 'General inquiry'
  const scopeLabel = SCOPE_LABEL[scope] ?? scope

  return systemPromptTemplate
    .replace('{{CONTEXT_HIGH}}', highStr)
    .replace('{{CONTEXT_ALL}}', allStr)
    .replace('{{FOCUS_SIGNAL}}', focusSignal)
    .replace('{{SCOPE_LABEL}}', scopeLabel)
    .replace('{{SCOPE_LABEL}}', scopeLabel)
}

/**
 * Open (find-or-create) a session and return sessionId + existing messages.
 */
export async function openAskSession({ accountId, contextScope, signalKey }) {
  const sessionId = await findOrCreateSignalSession({ accountId, contextScope, signalKey })
  const messages = await getSessionMessages(sessionId)
  return { sessionId, messages }
}

/**
 * Send a user message, get an LLM reply, persist both, and return updated messages.
 */
export async function sendAskMessage({ sessionId, accountId, contextScope, signalKey, signalMeta, userText }) {
  const [contextData, history] = await Promise.all([
    getAskContext(accountId, contextScope),
    getSessionMessages(sessionId),
  ])

  const systemPrompt = buildSystemPrompt(contextData, signalMeta, contextScope)
  const recentHistory = history.slice(-MAX_HISTORY)

  const apiMessages = [
    { role: 'system', content: systemPrompt },
    ...recentHistory.map((m) => ({ role: m.role, content: m.content })),
    { role: 'user', content: userText },
  ]

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${getApiKey()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: MODEL,
      temperature: 0.4,
      messages: apiMessages,
    }),
  })

  const payload = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(payload?.error?.message || `OpenAI request failed (${res.status})`)
  }

  const reply = payload?.choices?.[0]?.message?.content
  if (!reply) throw new Error('OpenAI returned an empty response')

  const now = new Date().toISOString()
  const newMessages = [
    { role: 'user', content: userText, created_at: now },
    { role: 'assistant', content: reply, created_at: now },
  ]
  const updatedMessages = await appendMessages(sessionId, newMessages)

  return { reply, messages: updatedMessages }
}

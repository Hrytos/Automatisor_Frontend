import { getAskContext } from '../api/askContext.js'
import { findOrCreateSignalSession, getSessionMessages, appendMessages } from '../api/abmChat.js'
import systemPromptTemplate from '../prompts/ask-automatisor.md?raw'

// Matches the model used by the Automatisor production chat backend.
const MODEL = 'gpt-5-mini'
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

const DESCRIPTION_LIMIT = 400

function joinLabel(...parts) {
  return parts.filter(Boolean).join(' › ')
}

function pushFact(results, section, label, value, description) {
  if (value === null || value === undefined) return
  const text = String(value).trim()
  if (!text) return
  results.push({
    section,
    label: label || '',
    value: text,
    description: description ? String(description).trim() : '',
  })
}

/**
 * Flatten one report section item. The context uses four table_type shapes:
 *   key_value            → rows[{ field, label, value, description }]
 *   group                → tables[{ title, rows[...] }]
 *   operational_snapshot → operations[{ operation, fields[...] }]
 *   records              → columns[{ field, label }] + records[{ row, cells{ field: {...} } }]
 */
function flattenItem(results, item, parentLabel) {
  const label = joinLabel(parentLabel, item.title || item.id)

  switch (item.table_type) {
    case 'group':
      for (const table of item.tables || []) {
        flattenItem(results, table, label)
      }
      break

    case 'operational_snapshot':
      for (const op of item.operations || []) {
        const opLabel = joinLabel(label, op.operation)
        for (const field of op.fields || []) {
          pushFact(results, opLabel, field.label || field.field, field.value, field.description)
        }
      }
      break

    case 'records': {
      const columns = item.columns || []
      for (const record of item.records || []) {
        const cells = record.cells || {}
        // Prefer the first column as the row's identifying label
        const firstField = columns[0]?.field
        const rowName = firstField && cells[firstField]?.value ? cells[firstField].value : `Row ${record.row ?? ''}`
        const rowLabel = joinLabel(label, String(rowName).slice(0, 80))

        for (const column of columns) {
          const cell = cells[column.field]
          if (!cell) continue
          pushFact(results, rowLabel, cell.label || column.label || column.field, cell.value, cell.description)
        }
      }
      break
    }

    default:
      // key_value and any unknown type that still carries rows
      for (const row of item.rows || []) {
        pushFact(results, label, row.label || row.field, row.value, row.description)
      }
      // Also walk nested tables/operations if an unknown type carries them
      for (const table of item.tables || []) {
        flattenItem(results, table, label)
      }
      break
  }
}

/**
 * Flatten a context tier (high / all) into a list of
 * { section, label, value, description } facts.
 */
function flattenContextTier(tier) {
  if (!tier || typeof tier !== 'object') return []
  const results = []

  for (const section of tier.sections || []) {
    const sectionLabel = section.section_title || section.section_id || ''
    for (const item of section.items || []) {
      flattenItem(results, item, sectionLabel)
    }
  }
  return results
}

/**
 * Serialize a context tier into readable lines for the prompt.
 */
function serializeContextTier(tier) {
  if (!tier || (typeof tier === 'object' && Object.keys(tier).length === 0)) {
    return '(no data)'
  }
  const facts = flattenContextTier(tier)
  if (!facts.length) {
    return JSON.stringify(tier)
  }
  return facts
    .map((f) => {
      const desc = f.description ? ` — ${f.description.slice(0, DESCRIPTION_LIMIT)}` : ''
      return `[${f.section}] ${f.label}: ${f.value}${desc}`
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
    .replaceAll('{{CONTEXT_HIGH}}', highStr)
    .replaceAll('{{CONTEXT_ALL}}', allStr)
    .replaceAll('{{FOCUS_SIGNAL}}', focusSignal)
    .replaceAll('{{SCOPE_LABEL}}', scopeLabel)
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

import { getAskContext } from '../api/askContext.js'
import { getSolution } from '../api/solution.js'
import { findOrCreateSignalSession, getSessionMessages, appendMessages } from '../api/abmChat.js'
import systemPromptTemplate from '../prompts/ask-automatisor.md?raw'
import { serializeContextTier, SCOPE_LABEL } from '../utils/contextSerialize.js'

// Matches the model used by the Automatisor production chat backend.
const MODEL = 'gpt-5-mini'
const MAX_HISTORY = 20

function getApiKey() {
  const key = import.meta.env.VITE_OPENAI_API_KEY
  if (!key) throw new Error('Missing VITE_OPENAI_API_KEY in .env.local (restart Vite after adding it)')
  return key
}

function buildSystemPrompt(contextData, signalMeta, scope, solution) {
  const highStr = serializeContextTier(contextData.high)
  const allStr = serializeContextTier(contextData.all)

  const focusSignal = signalMeta?.signal
    ? `${signalMeta.signal}${signalMeta.description ? ` — ${signalMeta.description}` : ''}`
    : 'General inquiry'
  const scopeLabel = SCOPE_LABEL[scope] ?? scope

  const solutionStr =
    solution ||
    'No solution description is on file. Do not claim the site is or is not a fit for a specific offering — answer only what the research supports, and say that the offering has not been defined.'

  const verdict = signalMeta?.fitmentVerdict
  const verdictStr = verdict
    ? `The fitment decision for this facility is **${verdict}**.`
    : 'No fitment decision applies to this session — this is not a fitment conversation. Ignore this section.'

  return systemPromptTemplate
    .replaceAll('{{CONTEXT_HIGH}}', highStr)
    .replaceAll('{{CONTEXT_ALL}}', allStr)
    .replaceAll('{{FOCUS_SIGNAL}}', focusSignal)
    .replaceAll('{{SCOPE_LABEL}}', scopeLabel)
    .replaceAll('{{SOLUTION}}', solutionStr)
    .replaceAll('{{FITMENT_VERDICT}}', verdictStr)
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
  const [contextData, history, solution] = await Promise.all([
    getAskContext(accountId, contextScope),
    getSessionMessages(sessionId),
    getSolution(accountId).catch(() => ''),
  ])

  const systemPrompt = buildSystemPrompt(contextData, signalMeta, contextScope, solution)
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

/**
 * Chat sessions, stored as JSON files under discovery/outputs/sessions/.
 *
 * This is a stand-in for the `automatisor_chatbot` table the main app uses.
 * The row shape, the field names and the function names all match
 * src/api/abmChat.js on purpose — one file here is one row there, so porting
 * means swapping the read/write bodies for Supabase calls and deleting the
 * rest. Nothing else in discovery knows where sessions live.
 *
 * Not included, because a POC does not need them: owner/team scoping, archive
 * flags, message feedback, and the identity matching that picks one session out
 * of many. A discovery session is identified by its id alone.
 */

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'

/** Matches CHAT_TOPIC in src/api/abmChat.js. Discovery is the new entry. */
export const CHAT_TOPIC = { DISCOVERY: 'discovery' }

const SESSION_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'outputs',
  'sessions',
)

/** Title is cut the same way appendMessages does it in the app. */
const TITLE_MAX = 60

function sessionPath(sessionId) {
  // Ids are generated here, but a client sends them back — never let one
  // walk out of the sessions folder.
  if (!/^[0-9a-f-]{36}$/i.test(String(sessionId || ''))) return null
  return resolve(SESSION_DIR, `${sessionId}.json`)
}

function readSession(sessionId) {
  const path = sessionPath(sessionId)
  if (!path) return null
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

function writeSession(row) {
  mkdirSync(SESSION_DIR, { recursive: true })
  writeFileSync(sessionPath(row.session_id), `${JSON.stringify(row, null, 2)}\n`)
  return row
}

/**
 * Find-or-create, same contract as the app's version: returns a session id.
 * Discovery has no account/site/ICP to key on, so an unknown id just makes a
 * new session rather than erroring.
 */
export async function findOrCreateChatSession({ sessionId = '', topic = CHAT_TOPIC.DISCOVERY } = {}) {
  const existing = sessionId ? readSession(sessionId) : null
  if (existing) return existing.session_id

  const now = new Date().toISOString()
  const row = writeSession({
    session_id: randomUUID(),
    topic,
    title: null,
    created_at: now,
    updated_at: now,
    messages: [],
  })
  return row.session_id
}

export async function getSessionMessages(sessionId) {
  const row = readSession(sessionId)
  return row && Array.isArray(row.messages) ? row.messages : []
}

/** Append a turn pair and title the session from the first user message. */
export async function appendMessages(sessionId, newMessages) {
  const row = readSession(sessionId)
  if (!row) throw new Error('Chat session not found')

  const current = Array.isArray(row.messages) ? row.messages : []
  const messages = [...current, ...(newMessages || [])]

  let { title } = row
  const firstUser = (newMessages || []).find((m) => m.role === 'user' && m.content)
  if (!current.length && firstUser && !String(title || '').trim()) {
    const text = String(firstUser.content).trim()
    title = text.length > TITLE_MAX ? `${text.slice(0, TITLE_MAX)}…` : text
  }

  writeSession({ ...row, messages, title, updated_at: new Date().toISOString() })
  return { messages, title: title ?? null }
}

/** Newest first, for a history list later. */
export async function listSessions() {
  let names = []
  try {
    names = readdirSync(SESSION_DIR).filter((name) => name.endsWith('.json'))
  } catch {
    return []
  }
  return names
    .map((name) => readSession(name.replace(/\.json$/, '')))
    .filter(Boolean)
    .map((row) => ({
      sessionId: row.session_id,
      title: row.title || 'New chat',
      topic: row.topic,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      turns: (row.messages || []).length,
    }))
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
}

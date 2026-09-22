#!/usr/bin/env node
/**
 * Local harness for the discovery chatbot.
 *
 *   npm start            → http://localhost:5180
 *   DISCOVERY_MOCK=1 npm start   → canned data, no API keys needed
 */

import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { answer, resultMetadata } from '../lib/chat.mjs'
import { googleMapsKey, loadEnvLocal, openAiKey } from '../lib/env.mjs'
import { addFacility, listFacilities } from '../lib/facilities.mjs'
import {
  appendMessages,
  findOrCreateChatSession,
  getSessionMessages,
  listSessions,
} from '../lib/sessions.mjs'

const UI_DIR = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(UI_DIR, '..')
const PORT = Number(process.env.PORT) || 5180

loadEnvLocal(ROOT)

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(`${JSON.stringify(data)}\n`)
}

function openSse(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  })
}

function sendSse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

function readBody(req) {
  return new Promise((done, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => done(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

async function handleChat(req, res) {
  let body
  try {
    body = JSON.parse(await readBody(req))
  } catch {
    return sendJson(res, 400, { error: 'Expected JSON.' })
  }

  const query = String(body.query || '').trim()
  if (!query) return sendJson(res, 400, { error: 'Missing query.' })

  // The session is the source of truth for the conversation, not the browser.
  // The client only carries an id; an unknown or missing one starts a new chat.
  const sessionId = await findOrCreateChatSession({ sessionId: String(body.sessionId || '') })

  // The whole session, not a slice. The classifier trims to its own window
  // internally, while a question about the results has to reach back past it —
  // four follow-ups is enough to push the result turn out of eight messages.
  const history = await getSessionMessages(sessionId)

  console.log(`[chat] ${query}`)
  openSse(res)

  const startedAt = Date.now()
  try {
    const result = await answer(query, {
      address: String(body.address || '').trim(),
      history,
      onProgress: ({ phase, detail }) => {
        console.log(`[chat]   ${phase}: ${detail}`)
        sendSse(res, 'progress', { phase, detail })
      },
    })
    const seconds = Math.round((Date.now() - startedAt) / 1000)
    console.log(`[chat] → ${result.kind}${result.sites ? ` (${result.sites.length} sites)` : ''} in ${seconds}s`)

    // The sentence is what the classifier reads; the metadata is the result
    // itself, kept so a later turn can talk about these sites rather than
    // searching for them again.
    const now = new Date().toISOString()
    const metadata = resultMetadata(result)
    await appendMessages(sessionId, [
      { role: 'user', content: query, created_at: now },
      {
        role: 'assistant',
        content: result.text,
        created_at: now,
        ...(metadata ? { metadata } : {}),
      },
    ])

    sendSse(res, 'done', { ...result, sessionId, elapsedSeconds: seconds })
  } catch (err) {
    // Real cause to the operator's console; the user gets nothing about
    // providers, status codes or internals.
    console.error(`[chat] failed: ${err.stack || err.message}`)
    sendSse(res, 'failed', { error: 'Something went wrong on my end. Try that again?' })
  }
  res.end()
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`)

  if (url.pathname === '/api/chat' && req.method === 'POST') return handleChat(req, res)

  if (url.pathname === '/api/facilities' && req.method === 'POST') {
    let body
    try {
      body = JSON.parse(await readBody(req))
    } catch {
      return sendJson(res, 400, { error: 'Expected JSON.' })
    }
    try {
      const result = addFacility(body.site || {}, body.source || {})
      console.log(
        `[facility] ${result.added ? 'added' : 'already there'}: ${body.site?.name} (${result.total} total)`,
      )
      return sendJson(res, 200, result)
    } catch (err) {
      console.error(`[facility] failed: ${err.message}`)
      return sendJson(res, 400, { error: 'Could not add that one.' })
    }
  }

  if (url.pathname === '/api/facilities' && req.method === 'GET') {
    return sendJson(res, 200, { facilities: listFacilities() })
  }

  if (url.pathname === '/api/sessions' && req.method === 'GET') {
    return sendJson(res, 200, { sessions: await listSessions() })
  }

  if (url.pathname === '/' || url.pathname === '/index.html') {
    try {
      // The Maps JS API runs in the browser, so its key has to reach the page.
      // That is how Google intends it to work — lock the key down with an HTTP
      // referrer restriction in Google Cloud rather than trying to hide it.
      const html = readFileSync(resolve(UI_DIR, 'index.html'), 'utf8').replaceAll(
        '{{MAPS_KEY}}',
        googleMapsKey(),
      )
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      return res.end(html)
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain' })
      return res.end(`Could not read index.html: ${err.message}`)
    }
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' })
  res.end('Not found')
})

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Try:\n  PORT=5181 npm start`)
  } else {
    console.error(`Server error: ${err.message}`)
  }
  process.exit(1)
})

server.listen(PORT, () => {
  console.log(`Discovery  →  http://localhost:${PORT}`)
  console.log('  Chats saved to outputs/sessions/ (stands in for Supabase)')
  // Both keys are required — there is no offline path.
  if (!openAiKey()) console.warn('  No OPENAI_API_KEY — every request will fail.')
  if (!googleMapsKey()) console.warn('  No GOOGLE_MAPS_API_KEY — every search will fail.')
})

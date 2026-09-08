#!/usr/bin/env node
/**
 * Local harness server for the step-1 UI.
 *
 * Research takes ~30s, so progress is streamed over SSE rather than leaving the
 * page on a blank spinner. Results are also written to output/<domain>/ so the
 * CLI and the UI share one source of truth.
 *
 * Usage:  node ui/server.mjs        →  http://localhost:5178
 */

import { createServer } from 'node:http'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { researchVendorWithAgent } from '../lib/research.mjs'
import { loadEnvLocal } from '../lib/env.mjs'
import { hostOf } from '../lib/http.mjs'
import {
  buildTrace, flushTracing, initTracing, tracePathFor, tracingEnabled, writeTrace,
} from '../lib/observability.mjs'

const UI_DIR = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(UI_DIR, '..')
const OUTPUT_DIR = resolve(ROOT, 'output')
const PORT = Number(process.env.PORT) || 5178

loadEnvLocal(ROOT)

function sendSse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

async function handleResearch(req, res, url) {
  const domain = (url.searchParams.get('domain') || '').trim()
  const name = (url.searchParams.get('name') || '').trim()

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  })

  if (!domain) {
    sendSse(res, 'failed', { error: 'Enter a domain first.' })
    return res.end()
  }

  const startedAt = Date.now()
  try {
    const result = await researchVendorWithAgent(
      { name, domain },
      { onProgress: ({ phase, detail }) => sendSse(res, 'progress', { phase, detail }) },
    )
    result.elapsedMs = result.elapsedMs ?? Date.now() - startedAt

    const dir = resolve(OUTPUT_DIR, result.domain || hostOf(domain))
    mkdirSync(dir, { recursive: true })
    writeFileSync(resolve(dir, '01-offerings.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8')
    writeTrace(
      tracePathFor(OUTPUT_DIR, result.domain),
      buildTrace({ vendor: name, domain: result.domain, result, attempts: result.attempts }),
    )
    await flushTracing()

    sendSse(res, result.error ? 'failed' : 'done', result)
  } catch (err) {
    sendSse(res, 'failed', { error: err.message })
  }
  res.end()
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`)

  if (url.pathname === '/api/research') return handleResearch(req, res, url)

  if (url.pathname === '/' || url.pathname === '/index.html') {
    try {
      const html = readFileSync(resolve(UI_DIR, 'index.html'))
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

await initTracing()

// A shared tool should say what is wrong, not print a stack trace at someone.
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Start it on another port:\n  PORT=5179 npm start`)
  } else {
    console.error(`Server error: ${err.message}`)
  }
  process.exit(1)
})

server.listen(PORT, () => {
  console.log(`Solution Finder  →  http://localhost:${PORT}`)
  console.log(tracingEnabled() ? '  Logfire: on' : '  Logfire: off (set LOGFIRE_TOKEN to enable)')
  if (!process.env.OPENAI_API_KEY) {
    console.warn('Warning: OPENAI_API_KEY not found in .env — research calls will fail.')
  }
})

#!/usr/bin/env node
/**
 * RETIRED — Local harness server (disabled).
 * Onboarding runs in the main app: npm run dev → /?setup=1
 * See ../RETIRED.md
 */
console.error('\nRETIRED: solution-finder/ui/server.mjs is disabled.\nUse repo root: npm run dev then /?setup=1\nSee solution-finder/RETIRED.md\n')
process.exit(1)

import { createServer } from 'node:http'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { researchVendorWithAgent } from '../lib/research.mjs'
import { findOffering, loadStep1 } from '../lib/catalogue.mjs'
import { fitOfferingWithAgent, loadStep3, renderFitMarkdown, step3Path } from '../lib/fit.mjs'
import { loadStep4, recommendIcpSegments, renderIcpMarkdown, step4Path } from '../lib/icp.mjs'
import {
  findAnswerConflicts,
  renderBatchDiscoverMarkdown,
  renderDiscoverMarkdown,
  runBatchDiscoverAmbiguity,
  runBatchDiscoverConflicts,
  runBatchDiscoverRanking,
  runDiscoverRanking,
  settleConflict,
  startDiscoverAmbiguity,
  step5BatchPath,
  step5Path,
} from '../lib/discover.mjs'
import { loadTestCorpus } from '../lib/testCorpus.mjs'
import { log, logError } from '../lib/log.mjs'
import { loadEnvLocal } from '../lib/env.mjs'
import { hostOf } from '../lib/http.mjs'
import {
  buildFitTrace,
  buildIcpTrace,
  buildTrace,
  fitTracePathFor,
  flushTracing,
  icpTracePathFor,
  initTracing,
  tracePathFor,
  tracingEnabled,
  writeTrace,
} from '../lib/observability.mjs'

const UI_DIR = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(UI_DIR, '..')
const OUTPUT_DIR = resolve(ROOT, 'output')
const PORT = Number(process.env.PORT) || 5178

loadEnvLocal(ROOT)

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(`${JSON.stringify(data)}\n`)
}

function sendSse(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

function openSse(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  })
}

function readBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function persistFit(result) {
  const dir = resolve(OUTPUT_DIR, result.domain)
  mkdirSync(dir, { recursive: true })
  writeFileSync(step3Path(OUTPUT_DIR, result.domain), `${JSON.stringify(result, null, 2)}\n`, 'utf8')
  writeFileSync(resolve(dir, '03-fit.md'), renderFitMarkdown(result), 'utf8')
  writeTrace(
    fitTracePathFor(OUTPUT_DIR, result.domain),
    buildFitTrace({ vendor: result.vendor, domain: result.domain, result, attempts: result.attempts }),
  )
}

function enrichFitWithProof(fit, step1) {
  if (!fit || fit.proof_points?.length) return fit
  const { offering } = findOffering(step1?.offerings || [], fit.name)
  if (!offering?.proof_points?.length) return fit
  return { ...fit, proof_points: offering.proof_points }
}

function persistIcp(result) {
  const dir = resolve(OUTPUT_DIR, result.domain)
  mkdirSync(dir, { recursive: true })
  writeFileSync(step4Path(OUTPUT_DIR, result.domain), `${JSON.stringify(result, null, 2)}\n`, 'utf8')
  writeFileSync(resolve(dir, '04-icp.md'), renderIcpMarkdown(result), 'utf8')
  writeTrace(
    icpTracePathFor(OUTPUT_DIR, result.domain),
    buildIcpTrace({ vendor: result.vendor, domain: result.domain, result }),
  )
}

function persistDiscover(domain, result) {
  const host = hostOf(domain)
  const dir = resolve(OUTPUT_DIR, host)
  mkdirSync(dir, { recursive: true })
  const rank = result.segment?.rank
  const path = step5Path(OUTPUT_DIR, host, rank)
  writeFileSync(path, `${JSON.stringify({ ...result, domain: host }, null, 2)}\n`, 'utf8')
  writeFileSync(path.replace(/\.json$/, '.md'), renderDiscoverMarkdown(result), 'utf8')
}

function persistDiscoverBatch(domain, batch) {
  const host = hostOf(domain)
  const dir = resolve(OUTPUT_DIR, host)
  mkdirSync(dir, { recursive: true })
  const path = step5BatchPath(OUTPUT_DIR, host)
  const payload = { ...batch, domain: host }
  writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  writeFileSync(path.replace(/\.json$/, '.md'), renderBatchDiscoverMarkdown(batch), 'utf8')
  for (const row of batch.segments || []) {
    if (!row.ok || row.segment?.rank == null) continue
    persistDiscover(host, row)
  }
}

async function handleResearch(req, res, url) {
  const domain = (url.searchParams.get('domain') || '').trim()
  const name = (url.searchParams.get('name') || '').trim()

  openSse(res)

  if (!domain) {
    sendSse(res, 'failed', { error: 'Enter a domain first.' })
    return res.end()
  }

  log('api', `GET /research — ${domain}`)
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

async function handleFit(req, res, url) {
  const domain = hostOf(url.searchParams.get('domain') || '')
  const offeringName = (url.searchParams.get('offering') || '').trim()

  openSse(res)

  if (!domain) {
    sendSse(res, 'failed', { error: 'Enter a domain first.' })
    return res.end()
  }
  if (!offeringName) {
    sendSse(res, 'failed', { error: 'Pick an offering first.' })
    return res.end()
  }

  const step1 = loadStep1(OUTPUT_DIR, domain)
  if (!step1?.offerings?.length) {
    sendSse(res, 'failed', { error: 'Research the vendor first, then pick an offering.' })
    return res.end()
  }

  const { offering, matches } = findOffering(step1.offerings, offeringName)
  if (!offering) {
    const names = (matches.length ? matches : step1.offerings).map((row) => row.name).join(', ')
    sendSse(res, 'failed', { error: `No offering matched "${offeringName}". Available: ${names}` })
    return res.end()
  }

  log('api', `GET /fit — ${domain} / ${offering.name || offeringName}`)
  try {
    const result = await fitOfferingWithAgent(
      {
        vendor: step1.vendor || '',
        domain,
        offering,
        siblings: step1.offerings.map((row) => row.name),
      },
      { onProgress: ({ phase, detail }) => sendSse(res, 'progress', { phase, detail }) },
    )
    persistFit(result)
    await flushTracing()
    sendSse(res, result.error ? 'failed' : 'done', result)
  } catch (err) {
    sendSse(res, 'failed', { error: err.message })
  }
  res.end()
}

async function handleIcpGenerate(req, res) {
  let body
  try {
    body = JSON.parse(await readBody(req))
  } catch {
    return sendJson(res, 400, { error: 'Expected JSON.' })
  }

  openSse(res)

  const domain = hostOf(body.domain || '')
  const name = String(body.name || '').trim()
  const goodFitText = String(body.goodFitText || '').trim()
  const badFitText = String(body.badFitText || '').trim()

  if (!domain) {
    sendSse(res, 'failed', { error: 'Missing domain.' })
    return res.end()
  }
  if (!name) {
    sendSse(res, 'failed', { error: 'Missing offering name.' })
    return res.end()
  }
  if (!goodFitText || !badFitText) {
    sendSse(res, 'failed', { error: 'goodFitText and badFitText are required.' })
    return res.end()
  }

  const fitProfile = {
    domain,
    vendor: String(body.vendor || '').trim(),
    name,
    description: String(body.description || '').trim(),
    goodFitText,
    badFitText,
  }

  log('api', `POST /icp/generate — ${domain} / ${name}`)
  try {
    const result = await recommendIcpSegments(fitProfile, {
      onProgress: ({ phase, detail }) => sendSse(res, 'progress', { phase, detail }),
    })
    persistIcp(result)
    await flushTracing()
    sendSse(res, result.error ? 'failed' : 'done', result)
  } catch (err) {
    sendSse(res, 'failed', { error: err.message })
  }
  res.end()
}

async function handleIcp(req, res) {
  const domain = hostOf(new URL(req.url, `http://localhost:${PORT}`).searchParams.get('domain') || '')

  openSse(res)

  if (!domain) {
    sendSse(res, 'failed', { error: 'Enter a domain first.' })
    return res.end()
  }

  const step1 = loadStep1(OUTPUT_DIR, domain)
  const fit = enrichFitWithProof(loadStep3(OUTPUT_DIR, domain), step1)
  if (!fit?.name) {
    sendSse(res, 'failed', { error: 'Build a fit profile first, then generate ICP segments.' })
    return res.end()
  }

  log('api', `GET /icp — ${domain}`)
  try {
    const result = await recommendIcpSegments(fit, {
      onProgress: ({ phase, detail }) => sendSse(res, 'progress', { phase, detail }),
    })
    persistIcp(result)
    await flushTracing()
    sendSse(res, result.error ? 'failed' : 'done', result)
  } catch (err) {
    sendSse(res, 'failed', { error: err.message })
  }
  res.end()
}

function handleLoad(req, res, url) {
  const domain = hostOf(url.searchParams.get('domain') || '')
  if (!domain) return sendJson(res, 400, { error: 'Enter a domain first.' })
  const offerings = loadStep1(OUTPUT_DIR, domain)
  const fit = loadStep3(OUTPUT_DIR, domain)
  const icp = loadStep4(OUTPUT_DIR, domain)
  if (!offerings && !fit && !icp) {
    return sendJson(res, 404, { error: `No saved run for ${domain}.` })
  }
  sendJson(res, 200, { domain, offerings, fit, icp })
}

async function handleSaveFit(req, res) {
  let body
  try {
    body = JSON.parse(await readBody(req))
  } catch {
    return sendJson(res, 400, { error: 'Expected JSON.' })
  }
  const domain = hostOf(body.domain || '')
  const goodFitText = String(body.goodFitText ?? body.goodFit ?? '').trim()
  const badFitText = String(body.badFitText ?? body.badFit ?? '').trim()
  if (!domain) return sendJson(res, 400, { error: 'Missing domain.' })

  const current = loadStep3(OUTPUT_DIR, domain)
  if (!current) return sendJson(res, 404, { error: 'No fit profile to edit. Pick an offering first.' })

  const next = {
    ...current,
    goodFitText,
    badFitText,
    edited: true,
  }
  writeFileSync(step3Path(OUTPUT_DIR, domain), `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  writeFileSync(resolve(OUTPUT_DIR, domain, '03-fit.md'), renderFitMarkdown(next), 'utf8')
  sendJson(res, 200, next)
}

async function handleDiscoverCorpus(_req, res) {
  try {
    const corpus = await loadTestCorpus()
    sendJson(res, 200, corpus.stats)
  } catch (err) {
    sendJson(res, 500, { error: err.message })
  }
}

async function handleDiscoverAmbiguity(req, res) {
  let body
  try {
    body = JSON.parse(await readBody(req))
  } catch {
    return sendJson(res, 400, { error: 'Expected JSON.' })
  }
  const criteria = String(body.criteria || '').trim()
  const seg = body.segment || null
  if (!criteria) return sendJson(res, 400, { error: 'Missing criteria.' })

  log('api', `POST /discover/ambiguity — rank ${seg?.rank ?? '?'} ${seg?.name || ''}`)

  try {
    const result = await startDiscoverAmbiguity({ criteria, segment: seg })
    sendJson(res, 200, result)
  } catch (err) {
    logError('api', 'ambiguity failed', err)
    sendJson(res, 500, { error: err.message })
  }
}

async function handleDiscoverConflicts(req, res) {
  let body
  try {
    body = JSON.parse(await readBody(req))
  } catch {
    return sendJson(res, 400, { error: 'Expected JSON.' })
  }
  const criteria = String(body.criteria || '').trim()
  const answers = Array.isArray(body.answers) ? body.answers : []
  if (!criteria) return sendJson(res, 400, { error: 'Missing criteria.' })

  log('api', `POST /discover/conflicts — ${answers.length} answer(s)`)

  try {
    const check = await findAnswerConflicts(criteria, answers)
    sendJson(res, 200, check)
  } catch (err) {
    logError('api', 'conflicts failed', err)
    sendJson(res, 500, { error: err.message })
  }
}

async function handleDiscoverBatchAmbiguity(req, res) {
  let body
  try {
    body = JSON.parse(await readBody(req))
  } catch {
    return sendJson(res, 400, { error: 'Expected JSON.' })
  }

  const segments = Array.isArray(body.segments) ? body.segments : []
  if (!segments.length) return sendJson(res, 400, { error: 'No segments to check.' })

  log('api', `POST /discover/batch/ambiguity — ${segments.length} segment(s)`)

  try {
    const batch = await runBatchDiscoverAmbiguity({ segments })
    sendJson(res, 200, batch)
  } catch (err) {
    logError('api', 'batch ambiguity failed', err)
    sendJson(res, 500, { error: err.message })
  }
}

async function handleDiscoverBatchConflicts(req, res) {
  let body
  try {
    body = JSON.parse(await readBody(req))
  } catch {
    return sendJson(res, 400, { error: 'Expected JSON.' })
  }

  const items = Array.isArray(body.items) ? body.items : []
  if (!items.length) return sendJson(res, 400, { error: 'No segments to check.' })

  log('api', `POST /discover/batch/conflicts — ${items.length} segment(s)`)

  try {
    const batch = await runBatchDiscoverConflicts({ items })
    sendJson(res, 200, batch)
  } catch (err) {
    logError('api', 'batch conflicts failed', err)
    sendJson(res, 500, { error: err.message })
  }
}

async function handleDiscoverBatchRank(req, res) {
  let body
  try {
    body = JSON.parse(await readBody(req))
  } catch {
    return sendJson(res, 400, { error: 'Expected JSON.' })
  }

  const domain = hostOf(body.domain || '')
  const items = Array.isArray(body.items) ? body.items : []
  if (!items.length) return sendJson(res, 400, { error: 'No segments to rank.' })

  log('api', `POST /discover/batch/rank — ${items.length} segment(s) domain=${domain || '(none)'}`)

  try {
    const batch = await runBatchDiscoverRanking({ items })
    if (domain) persistDiscoverBatch(domain, batch)
    await flushTracing()
    sendJson(res, 200, { ...batch, domain })
  } catch (err) {
    logError('api', 'batch rank failed', err)
    sendJson(res, 500, { error: err.message })
  }
}

async function handleDiscoverRank(req, res) {
  let body
  try {
    body = JSON.parse(await readBody(req))
  } catch {
    return sendJson(res, 400, { error: 'Expected JSON.' })
  }

  const domain = hostOf(body.domain || '')
  const criteria = String(body.criteria || '').trim()
  const answers = Array.isArray(body.answers) ? body.answers : []
  const segment = body.segment || null
  if (!criteria) return sendJson(res, 400, { error: 'Missing criteria.' })

  try {
    let finalAnswers = answers
    if (body.settlement) {
      finalAnswers = settleConflict(
        body.originalAnswers || answers,
        body.settlement,
        body.collidingIndexes || [],
      )
    }

    const result = await runDiscoverRanking({
      criteria,
      segment,
      answers: finalAnswers,
    })
    if (domain) persistDiscover(domain, result)
    await flushTracing()
    sendJson(res, 200, { ...result, domain })
  } catch (err) {
    sendJson(res, 500, { error: err.message })
  }
}

async function handleSaveIcp(req, res) {
  let body
  try {
    body = JSON.parse(await readBody(req))
  } catch {
    return sendJson(res, 400, { error: 'Expected JSON.' })
  }
  const domain = hostOf(body.domain || '')
  if (!domain) return sendJson(res, 400, { error: 'Missing domain.' })

  const current = loadStep4(OUTPUT_DIR, domain)
  if (!current) return sendJson(res, 404, { error: 'No ICP recommendations to edit. Generate them first.' })

  const segments = Array.isArray(body.segments) ? body.segments : current.segments
  const next = { ...current, segments, edited: true }
  writeFileSync(step4Path(OUTPUT_DIR, domain), `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  writeFileSync(resolve(OUTPUT_DIR, domain, '04-icp.md'), renderIcpMarkdown(next), 'utf8')
  sendJson(res, 200, next)
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`)

  if (url.pathname === '/api/research') return handleResearch(req, res, url)
  if (url.pathname === '/api/fit' && req.method === 'POST') return handleSaveFit(req, res)
  if (url.pathname === '/api/fit') return handleFit(req, res, url)
  if (url.pathname === '/api/icp/generate' && req.method === 'POST') return handleIcpGenerate(req, res)
  if (url.pathname === '/api/icp' && req.method === 'POST') return handleSaveIcp(req, res)
  if (url.pathname === '/api/icp') return handleIcp(req, res)
  if (url.pathname === '/api/load' && req.method === 'GET') return handleLoad(req, res, url)
  if (url.pathname === '/api/discover/corpus' && req.method === 'GET') return handleDiscoverCorpus(req, res)
  if (url.pathname === '/api/discover/ambiguity' && req.method === 'POST') return handleDiscoverAmbiguity(req, res)
  if (url.pathname === '/api/discover/conflicts' && req.method === 'POST') return handleDiscoverConflicts(req, res)
  if (url.pathname === '/api/discover/batch/ambiguity' && req.method === 'POST') return handleDiscoverBatchAmbiguity(req, res)
  if (url.pathname === '/api/discover/batch/conflicts' && req.method === 'POST') return handleDiscoverBatchConflicts(req, res)
  if (url.pathname === '/api/discover/batch/rank' && req.method === 'POST') return handleDiscoverBatchRank(req, res)
  if (url.pathname === '/api/discover/rank' && req.method === 'POST') return handleDiscoverRank(req, res)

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
  console.log('  Logs: stdout (each discover step prints here)')
  console.log(tracingEnabled() ? '  Logfire: on' : '  Logfire: off (set LOGFIRE_TOKEN to enable)')
  if (!process.env.OPENAI_API_KEY && !process.env.VITE_OPENAI_API_KEY) {
    console.warn('Warning: OPENAI_API_KEY not found — LLM calls will fail.')
  }
  if (!process.env.VITE_SUPABASE_URL) {
    console.warn('Warning: VITE_SUPABASE_URL not found — Discover corpus load will fail.')
  }
})

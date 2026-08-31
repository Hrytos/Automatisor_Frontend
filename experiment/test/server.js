#!/usr/bin/env node
/**
 * A small server so people can try the ICP pipeline in a browser instead of a terminal.
 *
 *   node experiment/server.js           → http://localhost:5174
 *   node experiment/server.js --port 8080
 *
 * Zero dependencies, same as the rest of experiment/. The OpenAI key stays in this process —
 * the page never sees it — so the link can be shared with colleagues on the same network.
 *
 * The endpoints are thin wrappers over the same code the CLI uses. Nothing is re-implemented
 * here, so what a colleague sees in the browser is what `run.js` would have printed.
 */
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadAccounts, corpusTokens } from '../code/corpus.js'
import { findAmbiguity, findAnswerConflicts, settleConflict } from '../code/ambiguity.js'
import { synthesizeCriteria } from '../code/synthesize.js'
import { rankByAccount } from '../code/rank.js'
import { buildReport, writeReport } from '../code/report.js'
import { resetUsage, usage } from '../code/openai.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const UI = resolve(HERE, '../ui/index.html')

function parseArgs(argv) {
  const args = { port: 5174 }
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--port') args.port = Number(argv[++i]) || args.port
  }
  return args
}

const args = parseArgs(process.argv.slice(2))

/**
 * The research is pulled from Supabase on every run — never from the file cache, never held
 * between requests.
 *
 * Ranking a colleague's criteria against a copy of the research from whenever this process
 * happened to start is the kind of wrong that looks right: the bands come back, they read fine,
 * and they describe sites that have since been re-researched. Paying a few seconds per run is
 * the cheaper mistake.
 */
function corpus() {
  return loadAccounts({ cache: false })
}

function readBody(req) {
  return new Promise((ok, fail) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
      if (raw.length > 2_000_000) fail(new Error('Request body too large'))
    })
    req.on('end', () => {
      try {
        ok(raw ? JSON.parse(raw) : {})
      } catch {
        fail(new Error('Body was not valid JSON'))
      }
    })
    req.on('error', fail)
  })
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

/** Normalize what the browser sends into the { id, question, answer } shape the code expects. */
function readAnswers(raw) {
  return (Array.isArray(raw) ? raw : [])
    .map((a, i) => ({
      id: String(a?.id || `q${i + 1}`),
      question: String(a?.question || '').trim(),
      answer: String(a?.answer || '').trim(),
      settlement: a?.settlement === true,
    }))
    .filter((a) => a.question && a.answer)
}

const routes = {
  /** Questions for a criteria, always recomputed — the same as the CLI. */
  async '/api/ambiguity'(body) {
    const criteria = String(body?.criteria || '').trim()
    if (!criteria) return { status: 400, payload: { error: 'Type an ICP criteria first.' } }

    const data = await corpus()
    const ambiguity = await findAmbiguity(criteria, data)
    return {
      status: 200,
      payload: {
        sites: data.sites.length,
        accounts: data.accounts.length,
        corpusTokens: corpusTokens(data),
        ...ambiguity,
      },
    }
  },

  /**
   * Check the answers against each other, optionally applying a settlement first.
   *
   * The browser sends back whatever answers array it last received, so the replace-on-settle
   * rule lives here and is never duplicated in the page.
   */
  async '/api/conflicts'(body) {
    const criteria = String(body?.criteria || '').trim()
    let answers = readAnswers(body?.answers)

    const settlement = body?.settlement
    if (settlement?.answer && Array.isArray(settlement?.collidingIndexes)) {
      answers = settleConflict(
        answers,
        readAnswers([{ ...settlement.answer, settlement: true }]),
        settlement.collidingIndexes,
      )
    }

    if (!answers.length) return { status: 200, payload: { answers, conflict: false } }

    const check = await findAnswerConflicts(criteria, answers)
    if (check.failed) {
      return {
        status: 502,
        payload: {
          error:
            'The conflict check could not run, so these answers cannot be confirmed compatible. ' +
            'Nothing was ranked — try again in a moment.',
        },
      }
    }
    return {
      status: 200,
      payload: {
        answers,
        conflict: check.conflict,
        why: check.why,
        collidingIndexes: check.collidingIndexes,
        question: check.questions[0] || null,
      },
    }
  },
}

/** Ranking streams, because it is the slow step and a silent spinner reads as a hang. */
async function rank(req, res, body) {
  const criteria = String(body?.criteria || '').trim()
  const answers = readAnswers(body?.answers)

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
  })
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)

  try {
    resetUsage()

    send('step', { label: 'Reading the latest research from Supabase' })
    const data = await corpus()
    send('step', { label: `Research loaded — ${data.sites.length} sites across ${data.accounts.length} accounts` })

    send('step', { label: 'Folding your answers into one criteria' })
    const synthesis = await synthesizeCriteria(criteria, answers)
    send('resolved', { resolved: synthesis.resolved, assumptions: synthesis.assumptions })

    send('step', { label: `Ranking ${data.accounts.length} accounts` })
    const started = Date.now()
    const ranking = await rankByAccount({
      resolved: synthesis.resolved,
      data,
      onProgress: (p) => send('progress', p),
    })
    const seconds = ((Date.now() - started) / 1000).toFixed(0)

    const stats = {
      'Sites assessed': ranking.results.length,
      Accounts: data.accounts.length,
      'Clarifying questions': answers.length,
      'Unranked sites': ranking.missing,
      'LLM calls': usage.calls,
      'Input tokens': usage.promptTokens.toLocaleString(),
      'Output tokens': usage.completionTokens.toLocaleString(),
      'Ranking time': `${seconds}s`,
    }

    const path = writeReport(
      buildReport({
        criteria,
        ambiguity: { ambiguous: answers.length > 0, considered: [] },
        answers,
        synthesis,
        ranking,
        stats,
      }),
      criteria,
      { tag: 'ui' },
    )

    send('done', {
      results: ranking.results,
      missing: ranking.missing,
      truncated: usage.truncated,
      stats,
      report: path.replace(`${process.cwd()}/`, ''),
    })
  } catch (err) {
    send('failed', { error: err.message })
  } finally {
    res.end()
  }
}

const server = createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && (req.url === '/' || req.url.startsWith('/?'))) {
      const html = readFileSync(UI)
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
      return res.end(html)
    }

    if (req.method === 'POST' && req.url === '/api/rank') {
      return rank(req, res, await readBody(req))
    }

    const route = routes[req.url]
    if (req.method === 'POST' && route) {
      const { status, payload } = await route(await readBody(req))
      return sendJson(res, status, payload)
    }

    return sendJson(res, 404, { error: 'Not found' })
  } catch (err) {
    return sendJson(res, 500, { error: err.message })
  }
})

server.listen(args.port, () => {
  console.log(`\n  ICP test UI   http://localhost:${args.port}`)
  console.log('  Share that link on your network; the OpenAI key stays in this process.\n')
  // A connectivity check only — the result is thrown away, and every run re-reads Supabase.
  corpus()
    .then((data) =>
      console.log(
        `  supabase reachable — ${data.sites.length} sites across ${data.accounts.length} accounts ` +
          `(${corpusTokens(data).toLocaleString()} tokens). Re-read live on every run.\n`,
      ),
    )
    .catch((err) => console.error(`  supabase unreachable: ${err.message}\n`))
})

#!/usr/bin/env node
/**
 * Smoke test: server HTTP API vs direct CLI code paths.
 *
 *   node experiment/smoke-cli-server.js [--port 5175] [--skip-rank]
 */
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadAccounts, corpusTokens } from '../code/corpus.js'
import { findAmbiguity, findAnswerConflicts } from '../code/ambiguity.js'
import { synthesizeCriteria } from '../code/synthesize.js'
import { readQuestionSnapshot } from '../code/questions-io.js'
import { resetUsage, usage } from '../code/openai.js'

const CRITERIA = '100k+ sqft DC'
const FROZEN = 'experiment/.cache/questions/100k-sqft-dc.json'
const PRESET = ['1', '1']
const EXPERIMENT = fileURLToPath(new URL('..', import.meta.url))
const REPO = fileURLToPath(new URL('../../', import.meta.url))
const RUN = fileURLToPath(new URL('./run.js', import.meta.url))
const SERVER = fileURLToPath(new URL('./server.js', import.meta.url))

function parseArgs(argv) {
  const args = { port: 5175, skipRank: false }
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--port') args.port = Number(argv[++i]) || args.port
    else if (argv[i] === '--skip-rank') args.skipRank = true
  }
  return args
}

function pickAnswers(questions, preset) {
  return questions.map((q, i) => {
    const n = Number(preset[i] || 1) - 1
    const option = q.options[n] || q.options[0]
    return { id: q.id, question: q.question, answer: option.label }
  })
}

async function serverPost(port, path, body) {
  const res = await fetch(`http://localhost:${port}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
  return data
}

async function waitForServer(port, ms = 90000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    try {
      const res = await fetch(`http://localhost:${port}/`, { signal: AbortSignal.timeout(2000) })
      if (res.ok) return true
    } catch {
      await new Promise((r) => setTimeout(r, 500))
    }
  }
  return false
}

function bandCounts(results) {
  const c = { High: 0, Medium: 0, Low: 0, Unranked: 0 }
  for (const r of results || []) c[r.confidence] = (c[r.confidence] || 0) + 1
  return c
}

function summarizeQuestions(label, questions) {
  console.log(`  ${label}: ${questions.length} question(s)`)
  for (const [i, q] of questions.entries()) {
    const text = q.question.length > 72 ? `${q.question.slice(0, 72)}…` : q.question
    console.log(`    Q${i + 1}: ${text}`)
  }
}

async function rankViaServer(port, criteria, answers) {
  const res = await fetch(`http://localhost:${port}/api/rank`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ criteria, answers }),
  })
  if (!res.ok) throw new Error(`rank HTTP ${res.status}`)

  let done = null
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  for (;;) {
    const { value, eof } = await reader.read()
    if (eof) break
    buf += decoder.decode(value, { stream: true })
    const parts = buf.split('\n\n')
    buf = parts.pop() || ''
    for (const block of parts) {
      const event = block.match(/^event: (\w+)/m)?.[1]
      const raw = block.match(/^data: (.+)$/m)?.[1]
      if (!event || !raw) continue
      const data = JSON.parse(raw)
      if (event === 'done') {
        done = data
        reader.cancel().catch(() => {})
        return done
      }
      if (event === 'failed') throw new Error(data.error || 'rank failed')
    }
  }
  return done
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  let child = null

  console.log('\n=== ICP smoke test ===')
  console.log(`Criteria: ${CRITERIA}`)
  resetUsage()

  if (!(await waitForServer(args.port, 3000))) {
    console.log(`  Starting server on :${args.port}…`)
    child = spawn('node', [SERVER, '--port', String(args.port)], {
      cwd: REPO,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout?.on('data', (d) => process.stdout.write(d))
    child.stderr?.on('data', (d) => process.stderr.write(d))
    if (!(await waitForServer(args.port))) throw new Error('Server did not start')
    console.log('  Server ready')
  } else {
    console.log(`  Server already up on :${args.port}`)
  }

  const cliData = await loadAccounts({ cache: true })
  const liveData = await loadAccounts({ cache: false })
  console.log('\n1. Corpus')
  console.log(
    `  CLI file cache: ${cliData.sites.length} sites, ${corpusTokens(cliData).toLocaleString()} tokens`,
  )
  console.log(
    `  Server live:    ${liveData.sites.length} sites, ${corpusTokens(liveData).toLocaleString()} tokens`,
  )
  if (cliData.sites.length !== liveData.sites.length) {
    console.log('  ⚠ site count differs — file cache may be stale vs Supabase')
  } else {
    console.log('  ✓ Same site count')
  }

  console.log('\n2. Ambiguity (live corpus = server path)')
  const serverAmb = await serverPost(args.port, '/api/ambiguity', { criteria: CRITERIA })
  const directAmb = await findAmbiguity(CRITERIA, liveData)
  summarizeQuestions('Server API', serverAmb.questions || [])
  summarizeQuestions('Direct call', directAmb.questions)

  const serverQs = (serverAmb.questions || []).map((q) => q.question)
  const directQs = directAmb.questions.map((q) => q.question)
  if (serverQs.length === directQs.length && serverQs.every((q, i) => q === directQs[i])) {
    console.log('  ✓ Server API and direct findAmbiguity match (same LLM calls)')
  } else if (serverQs.length === directQs.length) {
    console.log('  ~ Same question count; text differs (two separate LLM calls)')
  } else {
    console.log('  ⚠ Question count differs between server and direct call')
  }

  const frozen = readQuestionSnapshot(FROZEN)
  console.log(`\n3. Frozen snapshot (${frozen.savedAt.slice(0, 10)})`)
  summarizeQuestions('Frozen', frozen.questions)

  const serverAnswers = pickAnswers(serverAmb.questions || [], PRESET)
  const frozenAnswers = pickAnswers(frozen.questions, PRESET)

  console.log('\n4. Conflicts (preset 1,1)')
  const serverConflict = await serverPost(args.port, '/api/conflicts', {
    criteria: CRITERIA,
    answers: serverAnswers,
  })
  const directConflict = await findAnswerConflicts(CRITERIA, serverAnswers)
  const frozenConflict = await findAnswerConflicts(CRITERIA, frozenAnswers)

  console.log(`  Server API:  ${serverConflict.conflict ? 'collision found' : 'none'}`)
  console.log(`  Direct call: ${directConflict.conflict ? 'collision found' : 'none'}`)
  console.log(`  Frozen Qs:   ${frozenConflict.conflict ? 'collision found' : 'none'}`)
  if (serverConflict.conflict === directConflict.conflict) {
    console.log('  ✓ Server and direct conflict flag agree')
  } else {
    console.log('  ⚠ Conflict flag mismatch between server and direct')
  }

  console.log('\n5. Synthesis')
  const serverSynth = await synthesizeCriteria(CRITERIA, serverAnswers)
  const frozenSynth = await synthesizeCriteria(CRITERIA, frozenAnswers)
  console.log(`  Live:   ${serverSynth.resolved.slice(0, 100)}…`)
  console.log(`  Frozen: ${frozenSynth.resolved.slice(0, 100)}…`)

  if (args.skipRank) {
    console.log('\n6. Ranking skipped')
    console.log(`LLM calls in smoke script: ${usage.calls}`)
    child?.kill()
    return
  }

  console.log('\n6. Full ranking')
  console.log('  Server (live corpus + live questions)…')
  const serverRank = await rankViaServer(args.port, CRITERIA, serverAnswers)
  const sb = bandCounts(serverRank.results)
  console.log(`  Server: ${sb.High}H / ${sb.Medium}M / ${sb.Low}L / ${sb.Unranked ?? 0}U`)
  const mill = serverRank.results?.find((r) => r.address?.includes('1100 Mill'))
  if (mill) {
    console.log(
      `  1100 Mill Rd: ${mill.score?.toFixed(2)} ${mill.confidence}, self-argue?: ${/\?/.test(mill.evidence)}`,
    )
  }

  console.log('  CLI (file cache + frozen questions)…')
  const cliExit = await new Promise((resolve) => {
    const p = spawn(
      'node',
      [
        RUN,
        CRITERIA,
        '--questions-file',
        resolve(REPO, FROZEN),
        '--answers',
        '1,1',
        '--strict-presets',
        '--tag',
        'smoke-cli',
      ],
      { cwd: REPO, stdio: 'inherit' },
    )
    p.on('close', resolve)
  })
  console.log(`  CLI exit: ${cliExit}`)

  console.log('\n=== Done ===')
  console.log(`Server report: ${serverRank.report}`)
  console.log(`Smoke-script LLM calls (excl. CLI child): ${usage.calls}`)
  child?.kill()
}

main().catch((err) => {
  console.error(`Smoke test failed: ${err.message}`)
  process.exit(1)
})

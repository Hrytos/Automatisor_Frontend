#!/usr/bin/env node
/**
 * Parallel matrix with frozen clarifying questions.
 *
 * Track same  — identical --answers, medium vs high (fair reasoning-effort A/B)
 * Track varied — different option picks (and free text) to spread scores/evidence
 *
 *   node experiment/run-parallel-matrix.js           # both tracks in parallel
 *   node experiment/run-parallel-matrix.js same
 *   node experiment/run-parallel-matrix.js varied
 */
import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { questionSnapshotPath } from '../code/questions-io.js'
import { criteriaSlug } from '../code/report.js'

function criteriaKey(text) {
  return criteriaSlug(text).replace(/-/g, '')
}

const MATRIX_DIR = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(MATRIX_DIR, '..')
const MATRIX_SCRIPT = resolve(MATRIX_DIR, 'run-parallel-matrix.js')
const RUN = resolve(MATRIX_DIR, 'run.js')
const SNAPSHOT = resolve(MATRIX_DIR, 'snapshot-questions.js')
const OUTPUT = resolve(ROOT, 'output')

/** Medium vs high with identical answers — conflict follow-up tokens included where needed. */
const SAME_MATRIX = [
  {
    criteria: '100k+ sqft DC',
    pairs: [
      { tag: 'fs-strict-a', answers: '1,1', note: 'gross building + explicit DC' },
      { tag: 'fs-loose-b', answers: '2,2', note: 'leased sqft + primary distribution' },
      {
        tag: 'fs-freetext-c',
        answers: 'ft:Gross building area at the named address, including offices|2|1|1|1',
        note: 'free-text sqft + fulfillment DC + conflict settlements',
      },
    ],
  },
  {
    criteria: '2M+ annual case volume',
    pairs: [
      { tag: 'fs-cases-a', answers: '2|1', note: 'explicit cases only + site annual count required' },
      { tag: 'fs-cartons-b', answers: '1|1', note: 'cartons as cases + site annual count required' },
      {
        tag: 'fs-freetext-c',
        answers: 'ft:Annual outbound case or carton shipment volume at the site must reach 2 million|1',
        note: 'free-text outbound volume + explicit site count',
      },
    ],
  },
  {
    criteria: 'Sites using single pallet jacks',
    pairs: [
      { tag: 'fs-strict-a', answers: '1,1,1,1', note: 'one-pallet trip + site explicit + any use + conflict settle' },
      { tag: 'fs-conflict-b', answers: '2,3,1,2', note: 'manual + primary + site-only + conflict settle' },
      { tag: 'fs-inference-c', answers: '4,4,2', note: 'individual jack + dominant + account support' },
    ],
  },
]

/** Different option selections to measure resolved-criteria and score spread. */
const VARIED_MATRIX = [
  {
    criteria: '100k+ sqft DC',
    pairs: [
      { tag: 'fv-strict', answers: '1,1', note: 'gross building + explicit DC label' },
      { tag: 'fv-loose', answers: '2,2', note: 'leased + primary distribution' },
      {
        tag: 'fv-freetext',
        answers: 'ft:Warehouse operational floor area only, excluding offices|3',
        note: 'free-text warehouse-only sqft + any distribution activity',
      },
      { tag: 'fv-wide', answers: '3,3', note: 'campus aggregate + any distribution activity' },
      { tag: 'fv-narrow', answers: '1,4', note: 'gross building + primary DC excludes mfg/fulfillment' },
    ],
  },
  {
    criteria: '2M+ annual case volume',
    pairs: [
      { tag: 'fv-cases', answers: '2|1', note: 'explicit cases only + site annual count required' },
      { tag: 'fv-cartons', answers: '1|1', note: 'cartons as cases + site annual count required' },
      { tag: 'fv-annualize', answers: '1|2', note: 'cartons + annualize site rate' },
      {
        tag: 'fv-freetext',
        answers: 'ft:Sum of all case-handling movements including picks and shipments|1',
        note: 'free-text all movements + explicit site count',
      },
      { tag: 'fv-account', answers: '1|3', note: 'cartons + account volume qualifies sites' },
    ],
  },
  {
    criteria: 'Sites using single pallet jacks',
    pairs: [
      { tag: 'fv-strict', answers: '1,1,1', note: 'one pallet per trip + site explicit + any use' },
      { tag: 'fv-manual-primary', answers: '2,3,1,2', note: 'manual + account every site + any use + conflict settle site-only' },
      { tag: 'fv-dominant', answers: '4,4,2', note: 'individual jack + dominant + account support' },
      { tag: 'fv-any-use', answers: '1,1,4', note: 'one pallet + any use + infer from pallet flow' },
      { tag: 'fv-account', answers: '1,1,3,1', note: 'one pallet + any use + account every site + settle' },
    ],
  },
]

function runOne({ criteria, answers, tag, effort, questionsFile }) {
  const env = {
    ...process.env,
    OPTIONA_CONCURRENCY: process.env.OPTIONA_CONCURRENCY || '2',
  }
  if (effort) env.ICP_REASONING_EFFORT = effort
  else delete env.ICP_REASONING_EFFORT

  const args = [
    RUN,
    criteria,
    '--answers',
    answers,
    '--tag',
    tag,
    '--questions-file',
    questionsFile,
    '--strict-presets',
  ]

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { env, cwd: ROOT, stdio: 'inherit' })
    child.on('error', reject)
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`exit ${code}: ${criteria} ${tag}`)),
    )
  })
}

async function runTrack(name, matrix, { skipCriteria = [] } = {}) {
  const skip = new Set(skipCriteria.map((c) => criteriaKey(c)))
  const logPath = resolve(OUTPUT, `_parallel-${name}.log`)
  console.log(`\n[${name}] log → ${logPath.replace(ROOT + '/', '')}\n`)

  for (const row of matrix) {
    if (skip.has(criteriaKey(row.criteria))) {
      console.log(`\n[${name}] skip ${row.criteria}`)
      continue
    }
    const questionsFile = questionSnapshotPath(row.criteria)
    console.log(`\n${'='.repeat(72)}\n[${name}] ${row.criteria}\n${'='.repeat(72)}`)
    for (const preset of row.pairs) {
      const efforts = name === 'same' ? ['medium', 'high'] : ['medium']
      for (const effort of efforts) {
        const suffix = effort === 'high' ? 'high' : 'medium'
        const tag = `${preset.tag}-${suffix}`
        console.log(`\n--- [${name}] ${preset.tag}: ${preset.note} | answers: ${preset.answers} | ${suffix}`)
        await runOne({
          criteria: row.criteria,
          answers: preset.answers,
          tag,
          effort: effort === 'high' ? 'high' : '',
          questionsFile,
        })
      }
    }
  }
  console.log(`\n[${name}] track complete.`)
}

async function ensureSnapshots() {
  console.log('Ensuring frozen question snapshots...')
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SNAPSHOT], { cwd: ROOT, stdio: 'inherit' })
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error('snapshot failed'))))
  })
}

async function main() {
  const argv = process.argv.slice(2)
  const mode = argv.find((a) => !a.startsWith('--')) || 'both'
  const skipCriteria = argv
    .filter((a) => a.startsWith('--skip='))
    .flatMap((a) => a.slice(7).split(','))
    .map((s) => s.trim())
    .filter(Boolean)
  const skipSame = argv
    .filter((a) => a.startsWith('--skip-same='))
    .flatMap((a) => a.slice(12).split(','))
    .map((s) => s.trim())
    .filter(Boolean)
  const skipVariedFromArg = argv
    .filter((a) => a.startsWith('--skip-varied='))
    .flatMap((a) => a.slice(14).split(','))
    .map((s) => s.trim())
    .filter(Boolean)
  const skipVaried =
    skipVariedFromArg.length > 0
      ? skipVariedFromArg
      : mode === 'varied' && skipCriteria.length
        ? skipCriteria
        : []

  const trackOpts = { skipCriteria }

  await ensureSnapshots()

  if (mode === 'same') {
    await runTrack('same', SAME_MATRIX, { skipCriteria: skipSame })
    return
  }
  if (mode === 'varied') {
    await runTrack('varied', VARIED_MATRIX, { skipCriteria: skipVaried.length ? skipVaried : skipCriteria })
    return
  }
  if (mode === 'both') {
    const logSame = resolve(OUTPUT, '_parallel-same.log')
    const logVaried = resolve(OUTPUT, '_parallel-varied.log')
    console.log(`Launching both tracks in parallel:\n  same  → ${logSame.replace(ROOT + '/', '')}\n  varied → ${logVaried.replace(ROOT + '/', '')}\n`)

    const spawnTrack = (name, logPath, skipList) =>
      new Promise((resolve, reject) => {
        const log = createWriteStream(logPath, { flags: 'a' })
        log.write(`\n--- parallel track ${name} started ${new Date().toISOString()} ---\n`)
        const childArgs = [MATRIX_SCRIPT, name]
        for (const c of skipList) childArgs.push(`--skip=${c}`)
        const child = spawn(process.execPath, childArgs, {
          cwd: ROOT,
          env: { ...process.env, OPTIONA_CONCURRENCY: process.env.OPTIONA_CONCURRENCY || '2' },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        child.stdout.pipe(log)
        child.stderr.pipe(log)
        child.on('error', reject)
        child.on('close', (code) => {
          log.write(`\n--- track ${name} exit ${code} ${new Date().toISOString()} ---\n`)
          log.end()
          code === 0 ? resolve() : reject(new Error(`track ${name} failed with exit ${code}`))
        })
      })

    await Promise.all([
      spawnTrack('same', logSame, skipSame),
      spawnTrack('varied', logVaried, skipVaried.length ? skipVaried : ['100k sqft dc']),
    ])
    console.log('\nBoth parallel tracks complete.')
    return
  }
  throw new Error(`Unknown mode "${mode}" — use same, varied, or both`)
}

main().catch((err) => {
  console.error(err.message)
  process.exit(1)
})

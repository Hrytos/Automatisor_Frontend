#!/usr/bin/env node
/**
 * Run medium vs high reasoning pairs with identical --answers for fair comparison.
 * Usage: node experiment/run-reasoning-matrix.js
 */
import { spawn } from 'node:child_process'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const MATRIX_DIR = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(MATRIX_DIR, '..', '..')
const RUN = resolve(MATRIX_DIR, 'run.js')

const MATRIX = [
  {
    criteria: '100k+ sqft DC',
    pairs: [
      { tag: 'strict-a', answers: '1,1', note: 'gross building + explicit DC only' },
      { tag: 'loose-b', answers: '2,2', note: 'leased sqft + fulfillment/3PL warehouse' },
      {
        tag: 'freetext-c',
        answers: 'ft:Gross building area at the named address, including offices|2',
        note: 'free-text sqft rule + accept fulfillment/3PL',
      },
    ],
  },
  {
    criteria: '2M+ annual case volume',
    pairs: [
      { tag: 'cases-only-a', answers: '1', note: 'only volumes stated as cases' },
      { tag: 'cartons-b', answers: '2', note: 'cartons count as cases for outbound' },
      {
        tag: 'freetext-c',
        answers: 'ft:Annual outbound case or carton shipment volume at the site must reach 2 million',
        note: 'free-text volume definition',
      },
    ],
  },
  {
    criteria: 'Sites using single pallet jacks',
    pairs: [
      { tag: 'strict-a', answers: '1,1,1', note: 'manual jacks + site explicit + any use' },
      { tag: 'conflict-b', answers: '2,3,1', note: 'one-pallet trip + account every site + any use' },
      { tag: 'inference-c', answers: '4,4,2', note: 'manual one-pallet + infer from MHE + staging qualifies' },
    ],
  },
]

function runOne({ criteria, answers, tag, effort }) {
  const env = { ...process.env }
  if (effort) env.ICP_REASONING_EFFORT = effort
  else delete env.ICP_REASONING_EFFORT

  const sep = answers.includes('|') ? '|' : ','
  const args = [RUN, criteria, '--answers', answers, '--tag', `${tag}-${effort || 'medium'}`]

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { env, cwd: ROOT, stdio: 'inherit' })
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`exit ${code}: ${criteria} ${tag} ${effort}`))))
  })
}

async function main() {
  const only = process.argv.slice(2)
  const jobs = MATRIX.filter((row) => !only.length || only.some((x) => row.criteria.includes(x)))

  for (const row of jobs) {
    console.log(`\n${'='.repeat(72)}\n${row.criteria}\n${'='.repeat(72)}`)
    for (const preset of row.pairs) {
      console.log(`\n--- preset ${preset.tag}: ${preset.note} | answers: ${preset.answers}`)
      for (const effort of ['medium', 'high']) {
        console.log(`\n>>> ${effort} reasoning`)
        await runOne({ criteria: row.criteria, answers: preset.answers, tag: preset.tag, effort: effort === 'high' ? 'high' : '' })
      }
    }
  }
  console.log('\nAll matrix runs complete.')
}

main().catch((err) => {
  console.error(err.message)
  process.exit(1)
})

#!/usr/bin/env node
/**
 * Freeze clarifying questions once per criteria so preset indices stay comparable.
 *   node experiment/snapshot-questions.js
 *   node experiment/snapshot-questions.js "100k+ sqft DC"
 */
import { loadAccounts } from '../code/corpus.js'
import { findAmbiguity } from '../code/ambiguity.js'
import { resetUsage, usage } from '../code/openai.js'
import { writeQuestionSnapshot, snapshotExists, questionSnapshotPath } from '../code/questions-io.js'

const DEFAULT_CRITERIA = [
  '100k+ sqft DC',
  '2M+ annual case volume',
  'Sites using single pallet jacks',
]

async function snapshotOne(criteria, { force = false } = {}) {
  if (!force && snapshotExists(criteria)) {
    console.log(`  skip  ${criteria} (already at ${questionSnapshotPath(criteria)})`)
    return
  }
  process.stdout.write(`  snap  ${criteria}... `)
  const data = await loadAccounts()
  const ambiguity = await findAmbiguity(criteria, data)
  const path = writeQuestionSnapshot(criteria, ambiguity, data.sites.length)
  console.log(`${ambiguity.questions.length} question(s) → ${path.replace(process.cwd() + '/', '')}`)
}

async function main() {
  const only = process.argv.slice(2).filter((a) => !a.startsWith('--'))
  const force = process.argv.includes('--force')
  const list = only.length ? only : DEFAULT_CRITERIA

  resetUsage()
  console.log('Freezing clarifying questions (one LLM call per criteria)\n')
  for (const criteria of list) await snapshotOne(criteria, { force })
  console.log(`\nDone. ${usage.calls} LLM call(s), ${usage.promptTokens.toLocaleString()} input tokens`)
}

main().catch((err) => {
  console.error(err.message)
  process.exit(1)
})

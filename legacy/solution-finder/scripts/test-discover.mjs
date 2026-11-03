#!/usr/bin/env node
/**
 * Smoke test step 5 — run one criteria through ambiguity + rank on the test corpus.
 *
 * Usage:
 *   node scripts/test-discover.mjs
 *   node scripts/test-discover.mjs "80%+ case picks from ground level"
 */
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnvLocal } from '../lib/env.mjs'
import { runDiscoverRanking, startDiscoverAmbiguity } from '../lib/discover.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
loadEnvLocal(ROOT)

const criteria = process.argv[2]?.trim() || '2+ shifts for case picking'

console.log(`Testing Discover pipeline\nCriteria: ${criteria}\n`)

const start = await startDiscoverAmbiguity({ criteria, segment: { name: 'Smoke test', rank: 0 } })
console.log('Ambiguous:', start.ambiguity.ambiguous)
console.log('Reading:', start.ambiguity.reading || '(none)')
if (start.ambiguity.ambiguous) {
  console.log('\nQuestions returned — use the UI to answer. Exiting.')
  process.exit(0)
}

const result = await runDiscoverRanking({ criteria, segment: { name: 'Smoke test', rank: 0 }, answers: [] })
console.log('\nResolved:', result.resolvedCriteria)
console.log(`Ranked ${result.stats.ranked}/${result.corpus.sites} sites in ${(result.elapsedMs / 1000).toFixed(1)}s\n`)
for (const row of result.rankings) {
  console.log(`  ${row.fitment.padEnd(8)} ${row.score ?? '—'}  ${row.address}`)
}

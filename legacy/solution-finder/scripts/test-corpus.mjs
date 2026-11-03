#!/usr/bin/env node
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnvLocal } from '../lib/env.mjs'
import { loadTestCorpus } from '../lib/testCorpus.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
loadEnvLocal(ROOT)

const corpus = await loadTestCorpus()
console.log('Corpus:', JSON.stringify(corpus.stats, null, 2))
for (const site of corpus.sites) {
  console.log(`  ${site.siteId.slice(0, 8)}… ${site.address.slice(0, 55)} (${site.facts.length} facts)`)
}

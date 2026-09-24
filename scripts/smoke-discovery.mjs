/**
 * Smoke test: geo discovery stack is self-contained under src/ (no discovery/ sidecar imports).
 * Run: node scripts/smoke-discovery.mjs
 */
import { readFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const PROMPTS = ['src/prompts/discovery/intent.md', 'src/prompts/discovery/area.md']

const MODULES = [
  'src/GeoDiscoveryPage.jsx',
  'src/services/discovery/chat.js',
  'src/services/discovery/intent.js',
  'src/services/discovery/nearby.js',
  'src/services/discovery/area.js',
  'src/services/discovery/places.js',
  'src/services/discovery/relevance.js',
  'src/services/discovery/runTurn.js',
  'src/services/discovery/openai.js',
  'src/services/discovery/responses.js',
  'src/api/discoveryChat.js',
  'src/api/discoveryPortfolio.js',
]

let failed = 0

function ok(label) {
  console.log(`  ✓ ${label}`)
}

function fail(label, detail) {
  console.error(`  ✗ ${label}${detail ? `: ${detail}` : ''}`)
  failed += 1
}

console.log('Discovery smoke test\n')

console.log('Prompts')
for (const rel of PROMPTS) {
  const path = resolve(ROOT, rel)
  if (!existsSync(path)) {
    fail(rel, 'missing')
    continue
  }
  const text = readFileSync(path, 'utf8').trim()
  if (text.length < 50) {
    fail(rel, 'too short')
    continue
  }
  ok(rel)
}

console.log('\nModules exist')
for (const rel of MODULES) {
  if (!existsSync(resolve(ROOT, rel))) {
    fail(rel, 'missing')
    continue
  }
  ok(rel)
}

console.log('\nNo discovery/ sidecar imports in src/')
const { execSync } = await import('node:child_process')
try {
  const hits = execSync('rg "discovery/lib" src', {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim()
  if (hits) {
    fail('src', `unexpected refs:\n${hits}`)
  } else {
    ok('clean')
  }
} catch (err) {
  if (err.status === 1) {
    ok('clean')
  } else {
    fail('rg scan', err.message)
  }
}

console.log('')
if (failed) {
  console.error(`FAILED (${failed} check(s))`)
  process.exit(1)
}
console.log('PASSED — geo discovery is self-contained under src/')

/**
 * Smoke test: onboarding stack is self-contained (no solution-finder).
 * Run: node scripts/smoke-onboarding.mjs
 */
import { readFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const PROMPTS = [
  'src/prompts/onboarding/find-offerings.md',
  'src/prompts/onboarding/fit-profile.md',
  'src/prompts/onboarding/icp-recommendations.md',
  'src/prompts/icp/ambiguity.md',
  'src/prompts/icp/conflicts.md',
  'src/prompts/icp/synthesize.md',
  'src/prompts/icp/rank.md',
]

const MODULES = [
  'src/services/onboarding/research.js',
  'src/services/onboarding/fit.js',
  'src/services/onboarding/icpRecommend.js',
  'src/services/onboarding/discoverBatch.js',
  'src/services/onboarding/responses.js',
  'src/services/onboarding/persist.js',
  'src/services/icpPipeline.js',
  'src/lib/openaiClient.js',
  'src/lib/onboardingApi.js',
  'lambda/openai-chat/index.js',
]

const WIZARD = [
  'src/SetupStep1Solutions.jsx',
  'src/SetupStep2FitExamples.jsx',
  'src/SetupStep3IcpSegments.jsx',
  'src/SetupStep4Discover.jsx',
  'src/SetupWizardPage.jsx',
]

let failed = 0

function ok(label) {
  console.log(`  ✓ ${label}`)
}

function fail(label, detail) {
  console.error(`  ✗ ${label}${detail ? `: ${detail}` : ''}`)
  failed += 1
}

console.log('Onboarding smoke test\n')

console.log('Prompts')
for (const rel of PROMPTS) {
  const path = resolve(ROOT, rel)
  if (!existsSync(path)) {
    fail(rel, 'missing')
    continue
  }
  const text = readFileSync(path, 'utf8').trim()
  if (text.length < 100) {
    fail(rel, 'too short')
    continue
  }
  ok(rel)
}

console.log('\nModules exist')
for (const rel of MODULES) {
  const path = resolve(ROOT, rel)
  if (!existsSync(path)) {
    fail(rel, 'missing')
    continue
  }
  ok(rel)
}

console.log('\nWizard components (parse only)')
for (const rel of WIZARD) {
  const path = resolve(ROOT, rel)
  if (!existsSync(path)) {
    fail(rel, 'missing')
    continue
  }
  const text = readFileSync(path, 'utf8')
  if (text.includes('solution-finder')) {
    fail(rel, 'still references solution-finder')
    continue
  }
  ok(rel)
}

console.log('\nNo solution-finder imports in src/')
const { execSync } = await import('node:child_process')
try {
  const hits = execSync('rg "solution-finder" src lambda scripts --glob "!**/smoke-onboarding.mjs"', {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim()
  if (hits) {
    fail('src/lambda/scripts', `unexpected refs:\n${hits}`)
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
console.log('PASSED — safe to delete solution-finder/')

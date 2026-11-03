/**
 * Smoke test: onboarding stack is self-contained (no solution-finder).
 * Run: node scripts/smoke-onboarding.mjs
 */
import { readFileSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const PROMPTS = [
  'backend/app/prompts/onboarding/find-offerings.md',
  'backend/app/prompts/onboarding/fit-profile.md',
  'backend/app/prompts/onboarding/icp-recommendations.md',
  'backend/app/prompts/icp/ambiguity.md',
  'backend/app/prompts/icp/conflicts.md',
  'backend/app/prompts/icp/synthesize.md',
  'backend/app/prompts/icp/rank.md',
]

const MODULES = [
  'frontend/src/services/onboarding/research.js',
  'frontend/src/services/onboarding/fit.js',
  'frontend/src/services/onboarding/icpRecommend.js',
  'frontend/src/services/onboarding/discoverBatch.js',
  'frontend/src/services/onboarding/persist.js',
  'frontend/src/services/icpPipeline.js',
  'frontend/src/lib/onboardingApi.js',
  'backend/app/domain/onboarding.py',
  'backend/app/domain/icp_pipeline.py',
  'backend/app/ai/openai_client.py',
]

const WIZARD = [
  'frontend/src/SetupStep1Solutions.jsx',
  'frontend/src/SetupStep2FitExamples.jsx',
  'frontend/src/SetupStep3IcpSegments.jsx',
  'frontend/src/SetupStep4Discover.jsx',
  'frontend/src/SetupWizardPage.jsx',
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

console.log('\nNo solution-finder imports in frontend/src or backend/app')
const { execSync } = await import('node:child_process')
try {
  const hits = execSync('rg "solution-finder" frontend/src backend/app scripts --glob "!**/smoke-onboarding.mjs"', {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim()
  if (hits) {
    fail('frontend/backend/scripts', `unexpected refs:\n${hits}`)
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
console.log('PASSED — nothing references solution-finder/')

import assert from 'node:assert/strict'
import { needsOnboarding } from '../frontend/src/lib/onboarding.js'

const verifiedUser = {
  user_verified: true,
  email_verified: true,
}

assert.equal(needsOnboarding(verifiedUser, false), true)
assert.equal(needsOnboarding(verifiedUser, true), false)
assert.equal(needsOnboarding(verifiedUser, null), false)
assert.equal(needsOnboarding(null, false), false)

console.log('test-onboarding-gate: PASSED')

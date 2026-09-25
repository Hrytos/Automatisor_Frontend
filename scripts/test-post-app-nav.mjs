import assert from 'node:assert/strict'
import {
  GETTING_STARTED_NAV_ID,
  POST_LOGIN_NAV_ID,
  resolvePostAppNavId,
} from '../src/authConfig.js'

assert.equal(resolvePostAppNavId(null), POST_LOGIN_NAV_ID)
assert.equal(resolvePostAppNavId({ access_enabled: true }), POST_LOGIN_NAV_ID)
assert.equal(
  resolvePostAppNavId({ access_enabled: false, onboarding_complete: true }),
  GETTING_STARTED_NAV_ID,
)
assert.equal(
  resolvePostAppNavId({ access_enabled: false, onboarding_complete: false }),
  POST_LOGIN_NAV_ID,
)
assert.equal(
  resolvePostAppNavId({ access_enabled: false, onboarding_complete: undefined }),
  GETTING_STARTED_NAV_ID,
)

console.log('PASSED — resolvePostAppNavId')

import assert from 'node:assert/strict'
import { PATH, resolveRequiredPath } from '../src/appRoutes.js'

const base = {
  session: { user: { id: 'u' } },
  abmUser: {
    user_id: 'u',
    user_verified: true,
    email_verified: true,
    access_enabled: true,
    onboarding_complete: true,
  },
  abmUserLoading: false,
  authInProgress: false,
  showPasswordSetup: false,
  needsPolicyCompletion: false,
  needsEmailVerification: false,
  onboardingDue: false,
  tenancyState: 'ready',
  planGate: 'ok',
  accessPending: false,
}

assert.equal(resolveRequiredPath({ ...base, session: undefined, pathname: '/' }), null)
assert.equal(resolveRequiredPath({ ...base, session: null, abmUser: null, pathname: '/' }), PATH.login)
assert.equal(
  resolveRequiredPath({ ...base, session: null, pathname: PATH.login }),
  PATH.qualify,
  'abmUser without React session should still leave auth',
)
assert.equal(resolveRequiredPath({ ...base, session: null, abmUser: null, pathname: PATH.signup }), null)
assert.equal(resolveRequiredPath({ ...base, session: null, abmUser: null, pathname: PATH.confirmEmail }), null)
assert.equal(
  resolveRequiredPath({ ...base, session: null, abmUser: null, pathname: '/?setup=1' }),
  PATH.login,
)

assert.equal(resolveRequiredPath({ ...base, showPasswordSetup: true, pathname: PATH.login }), PATH.resetPassword)
assert.equal(resolveRequiredPath({ ...base, needsPolicyCompletion: true, pathname: PATH.login }), PATH.signup)
assert.equal(
  resolveRequiredPath({ ...base, needsEmailVerification: true, pathname: PATH.login }),
  PATH.confirmEmail,
)
assert.equal(
  resolveRequiredPath({
    ...base,
    needsPolicyCompletion: true,
    needsEmailVerification: true,
    pathname: PATH.signup,
  }),
  PATH.confirmEmail,
)
assert.equal(
  resolveRequiredPath({
    ...base,
    needsPolicyCompletion: true,
    needsEmailVerification: true,
    pathname: PATH.confirmEmail,
  }),
  null,
)

const onboarding = {
  ...base,
  onboardingDue: true,
  abmUser: { ...base.abmUser, onboarding_complete: false },
}
assert.equal(resolveRequiredPath({ ...onboarding, pathname: PATH.qualify }), PATH.setup)
assert.equal(resolveRequiredPath({ ...onboarding, pathname: PATH.setup }), null)
assert.equal(resolveRequiredPath({ ...onboarding, pathname: PATH.setupVideo }), null)
assert.equal(resolveRequiredPath({ ...onboarding, pathname: '/setup/3' }), null)
assert.equal(resolveRequiredPath({ ...onboarding, pathname: PATH.profile }), null)

const finished = { ...base, pathname: PATH.setup }
assert.equal(resolveRequiredPath(finished), PATH.qualify)
assert.equal(resolveRequiredPath({ ...base, pathname: PATH.setupVideo }), PATH.qualify)
assert.equal(resolveRequiredPath({ ...base, pathname: '/setup/2' }), PATH.qualify)
assert.equal(
  resolveRequiredPath({ ...base, accessPending: true, pathname: PATH.setup }),
  PATH.gettingStarted,
)
assert.equal(resolveRequiredPath({ ...base, pathname: '/' }), PATH.qualify)
assert.equal(resolveRequiredPath({ ...base, pathname: '/prospect/abc' }), null)
assert.equal(resolveRequiredPath({ ...base, pathname: '/facilities/site-1' }), null)
assert.equal(resolveRequiredPath({ ...base, tenancyState: 'org-select', pathname: PATH.qualify }), PATH.selectWorkspace)
assert.equal(resolveRequiredPath({ ...base, planGate: 'expired', pathname: PATH.qualify }), PATH.trialExpired)
assert.equal(resolveRequiredPath({ ...base, tenancyState: 'loading', pathname: PATH.qualify }), null)

console.log('PASSED — app routes')

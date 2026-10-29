const { test, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const { createHandler, _resetSecretsCache } = require('./index.js')

const USER_ID = 'u-1'
const TEAM = 't-1'
const ACCOUNT = 'a-1'
const SITE = 's-1'

function fakeSupabase(overrides = {}) {
  const tables = {
    automatisor_user: [{ user_id: USER_ID }],
    automatisor_team_member: [{ team_id: TEAM }],
    automatisor_team_account: [{ account_id: ACCOUNT }],
    accounts: [{ company_name: 'Target Corporation', account_domain: 'target.com' }],
    account_sites: [{ full_address: '1100 Valley Rd, Oconomowoc, WI 53066' }],
    automatisor_source_sites: [],
    ...overrides,
  }
  const calls = []
  const fetchFn = async (url) => {
    calls.push(url)
    if (url.endsWith('/auth/v1/user')) {
      return { ok: tables.signedIn !== false, json: async () => ({ id: 'auth-1', email: 'a@b.com' }) }
    }
    const table = url.split('/rest/v1/')[1].split('?')[0]
    const rows = typeof tables[table] === 'function' ? tables[table](url) : tables[table]
    return { ok: true, json: async () => rows }
  }
  return { fetchFn, calls }
}

function fakeAws({ jobs = [] } = {}) {
  const submitted = []
  return {
    submitted,
    getParameters: async ({ Names }) => ({
      Parameters: [
        { Name: Names[0], Value: 'https://x.supabase.co' },
        { Name: Names[1], Value: 'service-key' },
      ],
    }),
    listJobs: async ({ filters }) => ({
      jobSummaryList: typeof jobs === 'function' ? jobs(filters[0].values[0]) : jobs,
    }),
    submitJob: async (input) => {
      submitted.push(input)
      return { jobId: `job-${submitted.length}` }
    },
  }
}

function request(body, headers = { authorization: 'Bearer user-token' }) {
  return { headers, body: JSON.stringify(body) }
}

async function call(handler, event) {
  const res = await handler(event)
  return { status: res.statusCode, body: JSON.parse(res.body) }
}

beforeEach(() => {
  _resetSecretsCache()
  delete process.env.RESEARCH_DRY_RUN
  // Most tests below cover the full chain; the switch-off tests delete this.
  process.env.RESEARCH_RUN_DOWNSTREAM = 'true'
})

test('by default only the sources runs are submitted', async () => {
  delete process.env.RESEARCH_RUN_DOWNSTREAM
  const aws = fakeAws()
  const { fetchFn } = fakeSupabase()
  const res = await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT, siteId: SITE }))
  assert.equal(res.status, 200)
  assert.deepEqual(aws.submitted.map((j) => j.jobName), [`sources-site-${SITE}`, `sources-account-${ACCOUNT}`])
  assert.deepEqual(aws.submitted.map((j) => j.jobDefinition), ['sources-job', 'sources-job'])
  assert.equal(res.body.eventManager, undefined)
  assert.equal(res.body.report, undefined)
  assert.equal(res.body.account.eventManager, undefined)
})

test('by default an account request submits only its sources run', async () => {
  delete process.env.RESEARCH_RUN_DOWNSTREAM
  const aws = fakeAws()
  const { fetchFn } = fakeSupabase()
  const res = await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT }))
  assert.deepEqual(res.body, { started: true, jobId: 'job-1', jobName: `sources-account-${ACCOUNT}` })
  assert.equal(aws.submitted.length, 1)
})

test('by default a dry run shows only the sources commands', async () => {
  delete process.env.RESEARCH_RUN_DOWNSTREAM
  process.env.RESEARCH_DRY_RUN = 'true'
  const aws = fakeAws()
  const { fetchFn } = fakeSupabase()
  const res = await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT, siteId: SITE }))
  assert.equal(res.body.dryRun, true)
  assert.equal(res.body.eventManager, undefined)
  assert.equal(aws.submitted.length, 0)
})

test('account request starts an account run', async () => {
  const aws = fakeAws()
  const { fetchFn } = fakeSupabase()
  const res = await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT }))
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, {
    started: true,
    jobId: 'job-1',
    jobName: `sources-account-${ACCOUNT}`,
    eventManager: { jobId: 'job-2', jobName: `event-manager-account-${ACCOUNT}` },
    report: { jobId: 'job-3', jobName: `report-account-${ACCOUNT}` },
  })
  assert.deepEqual(aws.submitted[0].containerOverrides.command, [
    'account', '--company-name', 'Target Corporation', '--domain', 'target.com',
    '--account-id', ACCOUNT, '--execute',
  ])
  assert.equal(aws.submitted[0].jobDefinition, 'sources-job')
})

test('site request starts a site run with the address', async () => {
  const aws = fakeAws()
  const { fetchFn } = fakeSupabase()
  const res = await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT, siteId: SITE }))
  assert.equal(res.body.jobName, `sources-site-${SITE}`)
  const cmd = aws.submitted[0].containerOverrides.command
  assert.equal(cmd[0], 'site')
  assert.deepEqual(cmd.slice(-5), ['--address', '1100 Valley Rd, Oconomowoc, WI 53066', '--site-id', SITE, '--execute'])
})

test('a run already going is not started twice', async () => {
  const aws = fakeAws({ jobs: [{ jobId: 'old', status: 'SUCCEEDED' }, { jobId: 'live', status: 'RUNNABLE' }] })
  const { fetchFn } = fakeSupabase()
  const res = await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT }))
  assert.deepEqual(res.body, { started: false, reason: 'already_running', jobId: 'live', jobName: `sources-account-${ACCOUNT}` })
  assert.equal(aws.submitted.length, 0)
})

test('a finished earlier run does not block a new one', async () => {
  const aws = fakeAws({ jobs: [{ jobId: 'old', status: 'SUCCEEDED' }, { jobId: 'bad', status: 'FAILED' }] })
  const { fetchFn } = fakeSupabase()
  const res = await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT }))
  assert.equal(res.body.started, true)
})

test('dry run returns the command without starting anything', async () => {
  process.env.RESEARCH_DRY_RUN = 'true'
  const aws = fakeAws()
  const { fetchFn } = fakeSupabase()
  const res = await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT }))
  assert.equal(res.body.dryRun, true)
  assert.equal(res.body.command[0], 'account')
  assert.equal(aws.submitted.length, 0)
})

test('missing login is refused', async () => {
  const aws = fakeAws()
  const { fetchFn } = fakeSupabase()
  assert.equal((await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT }, {}))).status, 401)
  const signedOut = fakeSupabase({ signedIn: false })
  assert.equal((await call(createHandler(aws, signedOut.fetchFn), request({ teamId: TEAM, accountId: ACCOUNT }))).status, 401)
  assert.equal(aws.submitted.length, 0)
})

test('someone outside the team is refused', async () => {
  const aws = fakeAws()
  const { fetchFn } = fakeSupabase({ automatisor_team_member: [] })
  const res = await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT }))
  assert.equal(res.status, 403)
  assert.equal(aws.submitted.length, 0)
})

test('an account the team does not hold is refused', async () => {
  const aws = fakeAws()
  const { fetchFn } = fakeSupabase({ automatisor_team_account: [] })
  assert.equal((await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT }))).status, 403)
})

test('super admins skip the team check', async () => {
  const aws = fakeAws()
  const { fetchFn } = fakeSupabase({
    automatisor_user: [{ user_id: 'dcc21c7d-904c-4785-8cee-df67e9c289d8' }],
    automatisor_team_member: [],
    automatisor_team_account: [],
  })
  assert.equal((await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT }))).body.started, true)
})

test('account without a domain or unknown site is not started', async () => {
  const aws = fakeAws()
  const noDomain = fakeSupabase({ accounts: [{ company_name: 'X', account_domain: null }] })
  assert.equal((await call(createHandler(aws, noDomain.fetchFn), request({ teamId: TEAM, accountId: ACCOUNT }))).status, 422)
  const noSite = fakeSupabase({ account_sites: [] })
  assert.equal((await call(createHandler(aws, noSite.fetchFn), request({ teamId: TEAM, accountId: ACCOUNT, siteId: SITE }))).status, 422)
  assert.equal(aws.submitted.length, 0)
})

test('ids are encoded in Supabase queries', async () => {
  const aws = fakeAws()
  const { fetchFn, calls } = fakeSupabase()
  await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: 'a&x=1' }))
  assert.ok(calls.some((u) => u.includes('account_id=eq.a%26x%3D1')))
})

const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString()

test('sources pushed in the last 90 days skip the whole chain', async () => {
  const aws = fakeAws()
  const { fetchFn, calls } = fakeSupabase({ automatisor_source_sites: [{ updated_at: daysAgo(89) }] })
  const res = await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT, siteId: SITE }))
  assert.equal(res.body.reason, 'recently_run')
  assert.equal(aws.submitted.length, 0)
  assert.ok(calls.some((u) => u.includes('automatisor_source_sites') && u.includes(`site_id=eq.${SITE}`)))
})

test('older sources do not block a new run', async () => {
  const aws = fakeAws()
  const { fetchFn, calls } = fakeSupabase({ automatisor_source_sites: [{ updated_at: daysAgo(91) }] })
  const res = await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT }))
  assert.equal(res.body.started, true)
  assert.ok(calls.some((u) => u.includes('automatisor_source_sites') && u.includes('site_id=is.null')))
})

test('stored URLs are cut down to a bare domain', async () => {
  const aws = fakeAws()
  const { fetchFn } = fakeSupabase({ accounts: [{ company_name: 'Nestle', account_domain: 'https://www.Nestle.com/en?x=1' }] })
  await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT }))
  const cmd = aws.submitted[0].containerOverrides.command
  assert.equal(cmd[cmd.indexOf('--domain') + 1], 'nestle.com')
})

test('every request logs one outcome line', async (t) => {
  const lines = []
  t.mock.method(console, 'log', (line) => lines.push(line))
  const aws = fakeAws({ jobs: [{ jobId: 'live', status: 'RUNNING' }] })
  const { fetchFn } = fakeSupabase()
  await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT }))
  await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT }, {}))
  const logged = lines.map((l) => JSON.parse(l))
  assert.equal(logged[0].outcome, 'already_running')
  assert.equal(logged[0].accountId, ACCOUNT)
  assert.equal(logged[0].email, 'a@b.com')
  assert.equal(logged[1].outcome, 'refused')
  assert.equal(logged[1].detail, 'Missing Authorization header.')
})

// Source rows for the site only, or for the account only (site_id=is.null).
const sourcesFor = ({ site, account }) => (url) =>
  url.includes('site_id=is.null') ? account : site

test('site request for a new company also starts the account run', async () => {
  const aws = fakeAws()
  const { fetchFn } = fakeSupabase()
  const res = await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT, siteId: SITE }))
  assert.equal(res.body.started, true)
  assert.equal(res.body.account.started, true)
  assert.deepEqual(aws.submitted.map((j) => j.jobName), [
    `sources-site-${SITE}`, `sources-account-${ACCOUNT}`,
    `event-manager-account-${ACCOUNT}`, `report-account-${ACCOUNT}`,
    `event-manager-site-${SITE}`, `report-site-${SITE}`,
  ])
  assert.equal(aws.submitted[1].containerOverrides.command[0], 'account')
  // site event manager waits for both sources runs; each report waits for its event manager
  assert.deepEqual(aws.submitted[4].dependsOn, [{ jobId: 'job-1' }, { jobId: 'job-2' }])
  assert.deepEqual(aws.submitted[2].dependsOn, [{ jobId: 'job-2' }])
  assert.deepEqual(aws.submitted[3].dependsOn, [{ jobId: 'job-3' }])
  assert.deepEqual(aws.submitted[5].dependsOn, [{ jobId: 'job-5' }])
})

test('site request skips the account run when account sources are recent', async () => {
  const aws = fakeAws()
  const { fetchFn } = fakeSupabase({ automatisor_source_sites: sourcesFor({ site: [], account: [{ updated_at: daysAgo(3) }] }) })
  const res = await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT, siteId: SITE }))
  assert.equal(res.body.started, true)
  assert.equal(res.body.account.reason, 'recently_run')
  assert.deepEqual(aws.submitted.map((j) => j.jobName), [
    `sources-site-${SITE}`, `event-manager-site-${SITE}`, `report-site-${SITE}`,
  ])
  // nothing to wait for on the account side
  assert.deepEqual(aws.submitted[1].dependsOn, [{ jobId: 'job-1' }])
})

test('site request with recent site sources can still start the account run', async () => {
  const aws = fakeAws()
  const { fetchFn } = fakeSupabase({ automatisor_source_sites: sourcesFor({ site: [{ updated_at: daysAgo(3) }], account: [] }) })
  const res = await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT, siteId: SITE }))
  assert.equal(res.body.reason, 'recently_run')
  assert.equal(res.body.account.started, true)
  assert.equal(res.body.eventManager, undefined)
  assert.deepEqual(aws.submitted.map((j) => j.jobName), [
    `sources-account-${ACCOUNT}`, `event-manager-account-${ACCOUNT}`, `report-account-${ACCOUNT}`,
  ])
})

test('account request never adds a second run', async () => {
  const aws = fakeAws()
  const { fetchFn } = fakeSupabase()
  const res = await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT }))
  assert.equal(res.body.account, undefined)
  assert.deepEqual(aws.submitted.map((j) => j.jobDefinition), ['sources-job', 'event-manager-job', 'report-generator-job'])
})

test('dry run site request shows both commands and starts nothing', async (t) => {
  process.env.RESEARCH_DRY_RUN = 'true'
  const lines = []
  t.mock.method(console, 'log', (line) => lines.push(JSON.parse(line)))
  const aws = fakeAws()
  const { fetchFn } = fakeSupabase()
  const res = await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT, siteId: SITE }))
  assert.equal(res.body.command[0], 'site')
  assert.equal(res.body.account.command[0], 'account')
  assert.equal(aws.submitted.length, 0)
  assert.deepEqual(lines.map((l) => [l.outcome, l.siteId]), [['dry_run', SITE], ['dry_run', null]])
})

test('account chain uses the account commands and waits step by step', async () => {
  const aws = fakeAws()
  const { fetchFn } = fakeSupabase()
  await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT }))
  const [, em, report] = aws.submitted
  assert.equal(em.jobQueue, 'event-manager-queue')
  assert.deepEqual(em.containerOverrides.command, ['--mode', 'account', '--account-id', ACCOUNT])
  assert.deepEqual(em.dependsOn, [{ jobId: 'job-1' }])
  assert.deepEqual(report.containerOverrides.command, ['--mode', 'account', '--account-id', ACCOUNT])
  assert.deepEqual(report.dependsOn, [{ jobId: 'job-2' }])
})

test('site chain uses the site commands', async () => {
  const aws = fakeAws()
  const { fetchFn } = fakeSupabase({ automatisor_source_sites: sourcesFor({ site: [], account: [{ updated_at: daysAgo(3) }] }) })
  await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT, siteId: SITE }))
  assert.deepEqual(aws.submitted[1].containerOverrides.command, ['--site-id', SITE])
  assert.deepEqual(aws.submitted[2].containerOverrides.command, ['--mode', 'site', '--site-id', SITE])
})

test('a sources run already going gets no second chain', async () => {
  const aws = fakeAws({ jobs: [{ jobId: 'live', status: 'RUNNING' }] })
  const { fetchFn } = fakeSupabase()
  const res = await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT }))
  assert.equal(res.body.reason, 'already_running')
  assert.equal(res.body.eventManager, undefined)
  assert.equal(aws.submitted.length, 0)
})

test('site event manager waits for an account sources run that is already going', async () => {
  const aws = fakeAws({ jobs: (name) => (name.startsWith('sources-account') ? [{ jobId: 'acct-live', status: 'RUNNING' }] : []) })
  const { fetchFn } = fakeSupabase()
  const res = await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT, siteId: SITE }))
  assert.equal(res.body.account.reason, 'already_running')
  assert.deepEqual(aws.submitted.map((j) => j.jobName), [
    `sources-site-${SITE}`, `event-manager-site-${SITE}`, `report-site-${SITE}`,
  ])
  assert.deepEqual(aws.submitted[1].dependsOn, [{ jobId: 'job-1' }, { jobId: 'acct-live' }])
})

test('dry run shows the whole chain and starts nothing', async () => {
  process.env.RESEARCH_DRY_RUN = 'true'
  const aws = fakeAws()
  const { fetchFn } = fakeSupabase()
  const res = await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT, siteId: SITE }))
  assert.deepEqual(res.body.eventManager.command, ['--site-id', SITE])
  assert.deepEqual(res.body.report.command, ['--mode', 'site', '--site-id', SITE])
  assert.deepEqual(res.body.account.eventManager.command, ['--mode', 'account', '--account-id', ACCOUNT])
  assert.equal(aws.submitted.length, 0)
})

test('a stored LinkedIn page is passed to the account sources run', async () => {
  const aws = fakeAws()
  const { fetchFn, calls } = fakeSupabase({
    accounts: [{ company_name: 'BRW', account_domain: 'brwnow.com', linkedin_url: ' https://www.linkedin.com/company/br-williams/ ' }],
  })
  await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT }))
  assert.ok(calls.some((u) => u.includes('select=company_name,account_domain,linkedin_url')))
  assert.deepEqual(aws.submitted[0].containerOverrides.command, [
    'account', '--company-name', 'BRW', '--domain', 'brwnow.com', '--account-id', ACCOUNT,
    '--linkedin-url', 'https://www.linkedin.com/company/br-williams/', '--execute',
  ])
})

test('no stored LinkedIn page leaves the command as before', async () => {
  const aws = fakeAws()
  const { fetchFn } = fakeSupabase()
  await call(createHandler(aws, fetchFn), request({ teamId: TEAM, accountId: ACCOUNT, siteId: SITE }))
  const site = aws.submitted.find((j) => j.jobName.startsWith('sources-site'))
  const account = aws.submitted.find((j) => j.jobName.startsWith('sources-account'))
  assert.ok(!site.containerOverrides.command.includes('--linkedin-url'))
  assert.ok(!account.containerOverrides.command.includes('--linkedin-url'))
})

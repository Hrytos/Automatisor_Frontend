/**
 * Starts a sources run on AWS Batch when a user requests research.
 * With RESEARCH_RUN_DOWNSTREAM on, it also queues the rest of the chain:
 *   sources-job -> event-manager-job -> report-generator-job
 * Each step waits for the one before it (Batch dependsOn) and only starts if it succeeded.
 * Off by default: event manager and the report are started by hand for now.
 *
 * Browser -> Function URL -> this Lambda -> Batch SubmitJob.
 * The Lambda's IAM role carries the Batch permission, so no AWS key lives anywhere.
 *
 * Body: { teamId, accountId, siteId? }
 *   no siteId -> `sources account ...` ; siteId -> `sources site ...`
 *
 * CORS is configured on the Function URL — do not add Access-Control-* headers here.
 */

const JOB_QUEUE = process.env.JOB_QUEUE || 'event-manager-queue'
const JOB_DEFINITION = process.env.JOB_DEFINITION || 'sources-job'
const EVENT_MANAGER_JOB_DEFINITION = process.env.EVENT_MANAGER_JOB_DEFINITION || 'event-manager-job'
const REPORT_JOB_DEFINITION = process.env.REPORT_JOB_DEFINITION || 'report-generator-job'
const SUPABASE_URL_PARAM = process.env.SUPABASE_URL_PARAM || '/event-manager/SUPABASE_URL'
const SUPABASE_KEY_PARAM = process.env.SUPABASE_KEY_PARAM || '/event-manager/SUPABASE_KEY'
// Skip the whole chain when the account or site already got source data this recently.
const COOLDOWN_DAYS = Number(process.env.RESEARCH_COOLDOWN_DAYS || 90)

// Batch statuses that mean a run is still queued or going.
const ACTIVE_STATUSES = new Set(['SUBMITTED', 'PENDING', 'RUNNABLE', 'STARTING', 'RUNNING'])

// Same list as supabase/functions/_shared/superAdmin.ts.
const SUPER_ADMIN_USER_IDS = new Set([
  'dcc21c7d-904c-4785-8cee-df67e9c289d8',
  '28228e5a-d897-4621-9dc7-68cba1dc685b',
  'e42c0ffd-44a1-4404-a37e-2ecd340af7ae',
])

function isDryRun() {
  return /^(1|true|yes)$/i.test(String(process.env.RESEARCH_DRY_RUN || '').trim())
}

// Off unless set: queue event manager and the report after sources.
function runsDownstream() {
  return /^(1|true|yes)$/i.test(String(process.env.RESEARCH_RUN_DOWNSTREAM || '').trim())
}

function respond(statusCode, body) {
  return { statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

function parseBody(event) {
  const raw = event.body || '{}'
  return JSON.parse(event.isBase64Encoded ? Buffer.from(raw, 'base64').toString('utf8') : raw)
}

/** Default AWS clients. Loaded lazily so tests can run without the AWS SDK installed. */
function awsDeps() {
  const { BatchClient, ListJobsCommand, SubmitJobCommand } = require('@aws-sdk/client-batch')
  const { SSMClient, GetParametersCommand } = require('@aws-sdk/client-ssm')
  const batch = new BatchClient({})
  const ssm = new SSMClient({})
  return {
    listJobs: (input) => batch.send(new ListJobsCommand(input)),
    submitJob: (input) => batch.send(new SubmitJobCommand(input)),
    getParameters: (input) => ssm.send(new GetParametersCommand(input)),
  }
}

let cachedSecrets = null

async function loadSecrets(deps) {
  if (cachedSecrets) return cachedSecrets
  const out = await deps.getParameters({
    Names: [SUPABASE_URL_PARAM, SUPABASE_KEY_PARAM],
    WithDecryption: true,
  })
  const byName = Object.fromEntries((out.Parameters || []).map((p) => [p.Name, p.Value]))
  const url = String(byName[SUPABASE_URL_PARAM] || '').trim().replace(/\/$/, '')
  const key = String(byName[SUPABASE_KEY_PARAM] || '').trim()
  if (!url || !key) throw new Error('Supabase settings are missing in SSM.')
  cachedSecrets = { url, key }
  return cachedSecrets
}

function supabaseClient({ url, key }, fetchFn) {
  const headers = { apikey: key, Authorization: `Bearer ${key}` }
  return {
    async verifyUser(authHeader) {
      const res = await fetchFn(`${url}/auth/v1/user`, {
        headers: { apikey: key, Authorization: authHeader },
      })
      if (!res.ok) return null
      const user = await res.json()
      return user?.id ? user : null
    },
    async select(table, query) {
      const res = await fetchFn(`${url}/rest/v1/${table}?${query}`, { headers })
      if (!res.ok) throw new Error(`${table} lookup failed (${res.status})`)
      return res.json()
    },
  }
}

const eq = (value) => `eq.${encodeURIComponent(value)}`

/** "https://www.nestle.com/about" -> "nestle.com"; sources expects a bare domain. */
function bareDomain(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/^www\./, '')
    .split(/[/?#]/)[0]
}

async function callerCanRequest(db, userId, teamId, accountId) {
  if (SUPER_ADMIN_USER_IDS.has(String(userId))) return true
  const [member, link] = await Promise.all([
    db.select('automatisor_team_member', `select=team_id&user_id=${eq(userId)}&team_id=${eq(teamId)}&limit=1`),
    db.select('automatisor_team_account', `select=account_id&team_id=${eq(teamId)}&account_id=${eq(accountId)}&limit=1`),
  ])
  return member.length > 0 && link.length > 0
}

/** The sources command for this request, or an error message. */
async function buildCommand(db, accountId, siteId) {
  const [account] = await db.select(
    'accounts',
    `select=company_name,account_domain,linkedin_url&account_id=${eq(accountId)}&limit=1`,
  )
  if (!account) return { error: 'Account not found.' }
  const companyName = String(account.company_name || '').trim()
  const domain = bareDomain(account.account_domain)
  if (!companyName || !domain) return { error: 'Account needs a company name and domain.' }

  const base = ['--company-name', companyName, '--domain', domain, '--account-id', accountId]
  if (!siteId) {
    // A stored LinkedIn page saves the collector a search that can miss (e.g. an account named "BRW").
    const linkedinUrl = String(account.linkedin_url || '').trim()
    const linkedin = linkedinUrl ? ['--linkedin-url', linkedinUrl] : []
    return { jobName: `sources-account-${accountId}`, command: ['account', ...base, ...linkedin, '--execute'] }
  }

  const [site] = await db.select(
    'account_sites',
    `select=full_address&site_id=${eq(siteId)}&account_id=${eq(accountId)}&limit=1`,
  )
  const address = String(site?.full_address || '').trim()
  if (!address) return { error: 'Site not found for this account.' }
  return {
    jobName: `sources-site-${siteId}`,
    command: ['site', ...base, '--address', address, '--site-id', siteId, '--execute'],
  }
}

/** When this account (or site) last had source rows pushed, or null. */
async function lastSourcesUpdate(db, accountId, siteId) {
  const site = siteId ? eq(siteId) : 'is.null'
  const [row] = await db.select(
    'automatisor_source_sites',
    `select=updated_at&account_id=${eq(accountId)}&site_id=${site}&order=updated_at.desc&limit=1`,
  )
  return row?.updated_at ? new Date(row.updated_at) : null
}

async function findActiveJob(deps, jobName) {
  // With a filter, ListJobs returns every status, so pick out the live ones.
  const out = await deps.listJobs({
    jobQueue: JOB_QUEUE,
    filters: [{ name: 'JOB_NAME', values: [jobName] }],
  })
  return (out.jobSummaryList || []).find((j) => ACTIVE_STATUSES.has(j.status)) || null
}

function logOutcome(body, status, seen) {
  const outcome = body.started ? 'started'
    : body.dryRun ? 'dry_run'
    : body.reason || (status >= 500 ? 'error' : 'refused')
  console.log(JSON.stringify({
    tag: 'research-trigger', outcome, status, ...seen,
    jobName: body.jobName, jobId: body.jobId, detail: body.error,
    eventManagerJobId: body.eventManager?.jobId, reportJobId: body.report?.jobId,
  }))
}

/** Start the run unless it is already going or ran in the last COOLDOWN_DAYS. */
async function startIfDue(deps, db, plan, accountId, siteId) {
  const active = await findActiveJob(deps, plan.jobName)
  if (active) return { started: false, reason: 'already_running', jobId: active.jobId, jobName: plan.jobName }

  const lastUpdate = await lastSourcesUpdate(db, accountId, siteId)
  if (lastUpdate && Date.now() - lastUpdate.getTime() < COOLDOWN_DAYS * 86400000) {
    return {
      started: false,
      reason: 'recently_run',
      jobName: plan.jobName,
      lastUpdatedAt: lastUpdate.toISOString(),
      cooldownDays: COOLDOWN_DAYS,
    }
  }

  if (isDryRun()) return { started: false, dryRun: true, jobName: plan.jobName, command: plan.command }

  const job = await deps.submitJob({
    jobName: plan.jobName,
    jobQueue: JOB_QUEUE,
    jobDefinition: JOB_DEFINITION,
    containerOverrides: { command: plan.command },
  })
  return { started: true, jobId: job.jobId, jobName: plan.jobName }
}

/** Event manager + report commands for the same account or site as the sources run. */
function downstreamPlan(accountId, siteId) {
  if (!siteId) {
    return {
      eventManager: {
        jobName: `event-manager-account-${accountId}`,
        command: ['--mode', 'account', '--account-id', accountId],
      },
      report: {
        jobName: `report-account-${accountId}`,
        command: ['--mode', 'account', '--account-id', accountId],
      },
    }
  }
  return {
    eventManager: { jobName: `event-manager-site-${siteId}`, command: ['--site-id', siteId] },
    report: { jobName: `report-site-${siteId}`, command: ['--mode', 'site', '--site-id', siteId] },
  }
}

/**
 * After a sources run is started, queue event manager (after sources, plus *waitFor*)
 * and the report (after event manager). A skipped or already-running sources run gets
 * nothing new: recently run means skip the chain; already running means its chain exists.
 */
async function startChain(deps, result, accountId, siteId, waitFor = []) {
  if (!runsDownstream()) return result
  const plan = downstreamPlan(accountId, siteId)
  if (result.dryRun) {
    result.eventManager = plan.eventManager
    result.report = plan.report
    return result
  }
  if (!result.started) return result

  const em = await deps.submitJob({
    jobName: plan.eventManager.jobName,
    jobQueue: JOB_QUEUE,
    jobDefinition: EVENT_MANAGER_JOB_DEFINITION,
    dependsOn: [result.jobId, ...waitFor].map((jobId) => ({ jobId })),
    containerOverrides: { command: plan.eventManager.command },
  })
  const report = await deps.submitJob({
    jobName: plan.report.jobName,
    jobQueue: JOB_QUEUE,
    jobDefinition: REPORT_JOB_DEFINITION,
    dependsOn: [{ jobId: em.jobId }],
    containerOverrides: { command: plan.report.command },
  })
  result.eventManager = { jobId: em.jobId, jobName: plan.eventManager.jobName }
  result.report = { jobId: report.jobId, jobName: plan.report.jobName }
  return result
}

function createHandler(deps = awsDeps(), fetchFn = fetch) {
  // One JSON line per request, so CloudWatch Logs Insights can list every outcome.
  return async (event) => {
    const seen = {}
    const res = await handle(event, seen)
    const body = JSON.parse(res.body)
    logOutcome(body, res.statusCode, seen)
    // A site request may also have started the account's run.
    if (body.account) logOutcome(body.account, res.statusCode, { ...seen, siteId: null })
    return res
  }

  async function handle(event, seen) {
    try {
      const authHeader = event.headers?.authorization || event.headers?.Authorization
      if (!authHeader) return respond(401, { error: 'Missing Authorization header.' })

      const body = parseBody(event)
      const teamId = String(body.teamId || '').trim()
      const accountId = String(body.accountId || '').trim()
      const siteId = String(body.siteId || '').trim() || null
      Object.assign(seen, { teamId, accountId, siteId })
      if (!teamId || !accountId) return respond(400, { error: 'teamId and accountId are required.' })

      const db = supabaseClient(await loadSecrets(deps), fetchFn)
      const caller = await db.verifyUser(authHeader)
      if (!caller) return respond(401, { error: 'Not signed in.' })

      const [callerRow] = await db.select(
        'automatisor_user',
        `select=user_id&email=ilike.${encodeURIComponent(caller.email || '')}&limit=1`,
      )
      seen.email = caller.email
      if (!callerRow) return respond(404, { error: 'Automatisor user not found.' })
      if (!(await callerCanRequest(db, callerRow.user_id, teamId, accountId))) {
        return respond(403, { error: 'Not allowed to request research for this team.' })
      }

      const plan = await buildCommand(db, accountId, siteId)
      if (plan.error) return respond(422, { error: plan.error })
      const result = await startIfDue(deps, db, plan, accountId, siteId)

      // A new company added through a facility has no account sources yet,
      // so its site request starts the account run too.
      if (siteId) {
        result.account = await startIfDue(deps, db, await buildCommand(db, accountId, null), accountId, null)
        await startChain(deps, result.account, accountId, null)
        // A site run also reads the account's stored sources, so it waits for those too.
        const accountSources = result.account.started || result.account.reason === 'already_running'
          ? [result.account.jobId].filter(Boolean)
          : []
        await startChain(deps, result, accountId, siteId, accountSources)
      } else {
        await startChain(deps, result, accountId, null)
      }
      return respond(200, result)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to start research run.'
      console.error('[research-trigger]', message)
      return respond(500, { error: message })
    }
  }
}

let defaultHandler = null

exports.handler = (event) => {
  defaultHandler ||= createHandler()
  return defaultHandler(event)
}

exports.createHandler = createHandler
exports._resetSecretsCache = () => {
  cachedSecrets = null
}

/**
 * Tracing for the research agent.
 *
 * Two outputs, deliberately:
 *
 *   1. A local trace file per run, always written. Self-contained, diffable, and
 *      works with no account or network — this is what makes two runs comparable
 *      when the agent returns different offerings for the same vendor.
 *   2. Logfire spans, when LOGFIRE_TOKEN is set. Same data, with a timeline UI and
 *      history across runs.
 *
 * What a trace can and cannot show: the Responses API reports every search query and
 * every page opened, plus token usage — so we see what the agent *did*. It does not
 * return reasoning summaries for this model, so we cannot see what it *thought*.
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

let logfire = null
let enabled = false

export async function initTracing() {
  if (logfire) return enabled
  if (!process.env.LOGFIRE_TOKEN) return false
  try {
    logfire = await import('@pydantic/logfire-node')
    logfire.configure({
      serviceName: process.env.LOGFIRE_SERVICE_NAME || 'abm-solution-finder',
      token: process.env.LOGFIRE_TOKEN,
    })
    enabled = true
  } catch (err) {
    console.warn(`[tracing] Logfire disabled: ${err.message}`)
    enabled = false
  }
  return enabled
}

export function tracingEnabled() {
  return enabled
}

/** Run `fn` inside a span when Logfire is on; otherwise just run it. */
export async function withSpan(name, attributes, fn) {
  if (!enabled || !logfire) return fn()
  return logfire.span(name, attributes, {}, async () => fn())
}

export function logEvent(message, attributes = {}) {
  if (enabled && logfire) logfire.info(message, attributes)
}

export async function flushTracing() {
  if (enabled && logfire?.forceFlush) {
    try {
      await logfire.forceFlush({ timeoutMillis: 5000 })
    } catch {
      /* never fail a run on a flush */
    }
  }
}

/**
 * Flatten one run into a record that answers "why did this run differ from the last".
 * Kept small on purpose: queries, pages opened, cost, and what each offering ended up
 * citing — enough to diff two runs by eye.
 */
export function buildTrace({ vendor, domain, result, attempts }) {
  return {
    domain,
    vendor: vendor || '',
    at: new Date().toISOString(),
    elapsedMs: result.elapsedMs,
    model: attempts[0]?.model || '',
    outcome: {
      offerings: result.offerings.map((o) => o.name),
      proofPoints: result.stats.proofPoints,
      citations: result.stats.citations,
      citationsOk: result.stats.citationsOk,
      warnings: result.warnings,
    },
    attempts: attempts.map((attempt, index) => ({
      attempt: index + 1,
      reason: attempt.reason,
      searches: attempt.actions.filter((a) => a.kind === 'search').map((a) => a.value),
      opened: attempt.actions.filter((a) => a.kind === 'open').map((a) => a.value),
      usage: attempt.usage,
      returned: attempt.offerings.map((o) => o.name),
      problems: attempt.problems,
    })),
    citations: result.sources.map((s) => ({ url: s.url, state: s.state, status: s.status })),
  }
}

export function writeTrace(path, trace) {
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, `${JSON.stringify(trace, null, 2)}\n`, 'utf8')
  } catch (err) {
    console.warn(`[tracing] could not write trace: ${err.message}`)
  }
}

export function tracePathFor(outputDir, domain) {
  return resolve(outputDir, domain, 'trace.json')
}

export function describeTracePathFor(outputDir, domain) {
  return resolve(outputDir, domain, '02-trace.json')
}

export function fitTracePathFor(outputDir, domain) {
  return resolve(outputDir, domain, '03-trace.json')
}

export function icpTracePathFor(outputDir, domain) {
  return resolve(outputDir, domain, '04-trace.json')
}

export function buildFitTrace({ vendor, domain, result, attempts }) {
  return {
    domain,
    vendor: vendor || '',
    at: new Date().toISOString(),
    elapsedMs: result.elapsedMs,
    model: attempts[0]?.model || '',
    outcome: {
      name: result.name,
      goodFit: (result.goodFit || []).map((row) => row.line),
      badFit: (result.badFit || []).map((row) => row.line),
      citations: result.stats.citations,
      citationsOk: result.stats.citationsOk,
      warnings: result.warnings,
    },
    attempts: attempts.map((attempt, index) => ({
      attempt: index + 1,
      reason: attempt.reason,
      searches: attempt.actions.filter((a) => a.kind === 'search').map((a) => a.value),
      opened: attempt.actions.filter((a) => a.kind === 'open').map((a) => a.value),
      usage: attempt.usage,
      problems: attempt.problems,
    })),
    citations: result.sources.map((s) => ({ url: s.url, state: s.state, status: s.status })),
  }
}

export function buildIcpTrace({ vendor, domain, result }) {
  return {
    domain,
    vendor: vendor || '',
    at: new Date().toISOString(),
    elapsedMs: result.elapsedMs,
    model: result.model || '',
    outcome: {
      name: result.name,
      segments: (result.segments || []).map((row) => ({ name: row.name, axis: row.axis })),
      warnings: result.warnings,
    },
    usage: result.usage,
  }
}

/** Same idea as buildTrace, for a single-offering description run. */
export function buildDescribeTrace({ vendor, domain, result, attempts }) {
  return {
    domain,
    vendor: vendor || '',
    at: new Date().toISOString(),
    elapsedMs: result.elapsedMs,
    model: attempts[0]?.model || '',
    outcome: {
      name: result.name,
      proofPoints: result.stats.proofPoints,
      citations: result.stats.citations,
      citationsOk: result.stats.citationsOk,
      warnings: result.warnings,
    },
    attempts: attempts.map((attempt, index) => ({
      attempt: index + 1,
      reason: attempt.reason,
      searches: attempt.actions.filter((a) => a.kind === 'search').map((a) => a.value),
      opened: attempt.actions.filter((a) => a.kind === 'open').map((a) => a.value),
      usage: attempt.usage,
      problems: attempt.problems,
    })),
    citations: result.sources.map((s) => ({ url: s.url, state: s.state, status: s.status })),
  }
}

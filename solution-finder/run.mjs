#!/usr/bin/env node
/**
 * Solution Finder — vendor domain in, the offerings they sell out.
 *
 * One prompt per vendor. The model searches the web and reads pages itself, so
 * there is no crawler here: no sitemap parsing, no path heuristics. Every URL it
 * cites is then fetched and checked before we report it as read.
 *
 * Usage:
 *   node run.mjs cartesiankinetics.com
 *   node run.mjs --vendors vendors.txt --concurrency 3
 *   node run.mjs --vendors vendors.txt --only exotec
 *   node run.mjs vecnarobotics.com --offering CaseFlow
 *   node run.mjs vecnarobotics.com --icp
 *   node run.mjs vecnarobotics.com --discover --rank 1
 *   node run.mjs vecnarobotics.com --discover-all
 *
 * Output:
 *   output/<domain>/01-offerings.json   offerings, citations, proof points
 *   output/<domain>/03-fit.json         goodFit / badFit for the chosen offering
 *   output/<domain>/04-icp.json         ICP segment recommendations
 *   output/<domain>/trace.json          what the agent searched and opened
 *   output/offerings.json + offerings.md
 */

console.error('\nRETIRED: solution-finder/run.mjs is disabled.\nUse repo root: npm run dev then /?setup=1\nSee solution-finder/RETIRED.md\n')
process.exit(1)

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mapWithConcurrency } from './lib/concurrency.mjs'
import { hostOf } from './lib/http.mjs'
import { loadEnvLocal } from './lib/env.mjs'
import { researchVendorWithAgent } from './lib/research.mjs'
import { findOffering, loadStep1 } from './lib/catalogue.mjs'
import { fitOfferingWithAgent, loadStep3, renderFitMarkdown, step3Path } from './lib/fit.mjs'
import { loadStep4, recommendIcpSegments, renderIcpMarkdown, step4Path } from './lib/icp.mjs'
import {
  renderBatchDiscoverMarkdown,
  renderDiscoverMarkdown,
  runBatchDiscoverRanking,
  runDiscoverRanking,
  startDiscoverAmbiguity,
  step5BatchPath,
  step5Path,
} from './lib/discover.mjs'
import {
  buildFitTrace,
  buildIcpTrace,
  buildTrace,
  fitTracePathFor,
  flushTracing,
  icpTracePathFor,
  initTracing,
  tracePathFor,
  tracingEnabled,
  writeTrace,
} from './lib/observability.mjs'

const ROOT = dirname(fileURLToPath(import.meta.url))
const OUTPUT_DIR = resolve(ROOT, 'output')
const DEFAULT_CONCURRENCY = 3

function parseArgs(argv) {
  const args = { vendors: [], file: '', concurrency: DEFAULT_CONCURRENCY, only: '', offering: '', icp: false, discover: false, discoverAll: false, rank: 1 }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if ((arg === '--vendors' || arg === '-v') && argv[i + 1]) args.file = argv[++i]
    else if (arg === '--concurrency' && argv[i + 1]) args.concurrency = Math.max(1, Number(argv[++i]) || DEFAULT_CONCURRENCY)
    else if (arg === '--only' && argv[i + 1]) args.only = argv[++i].trim().toLowerCase()
    else if (arg === '--offering' && argv[i + 1]) args.offering = argv[++i].trim()
    else if (arg === '--rank' && argv[i + 1]) args.rank = Math.max(1, Number(argv[++i]) || 1)
    else if (arg === '--icp') args.icp = true
    else if (arg === '--discover') args.discover = true
    else if (arg === '--discover-all') args.discoverAll = true
    else if (!arg.startsWith('-')) args.vendors.push(arg)
  }
  return args
}

/** "Name, domain.com", "Name<TAB>domain.com", "Name  domain.com", or a bare domain. */
function parseVendorLine(line) {
  const text = line.split('#')[0].trim()
  if (!text) return null
  const parts = text.split(/\t+|,|\s{2,}/).map((part) => part.trim()).filter(Boolean)
  if (!parts.length) return null
  const domainIndex = parts.findLastIndex(
    (part) => /^https?:\/\//i.test(part) || /^[^\s/]+\.[a-z]{2,}(\/|$)/i.test(part),
  )
  if (domainIndex === -1) return null
  return { name: parts.slice(0, domainIndex).join(' ').trim(), domain: parts[domainIndex] }
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

function renderMarkdown(results) {
  const lines = ['# Solution Finder — Offerings', '']
  for (const result of results) {
    lines.push(`## ${result.vendor || result.domain}`, `\`${result.domain}\``, '')
    if (result.error) {
      lines.push(`> **${result.error}**`, '')
      continue
    }
    for (const offering of result.offerings) {
      const flag = offering.confidence && offering.confidence !== 'High' ? ` _(${offering.confidence} confidence)_` : ''
      lines.push(`### ${offering.name}${flag}`, offering.description, '')
      lines.push(`Source: ${offering.source_url}`, '')
      for (const point of offering.proof_points || []) {
        lines.push(`- **${point.customer}** — ${point.result}  <${point.url}>${point.url_ok ? '' : '  ⚠ unreachable'}`)
      }
      if ((offering.proof_points || []).length) lines.push('')
      const cites = (offering.citations || []).filter((c) => c.ok)
      if (cites.length) lines.push(`Citations: ${cites.map((c) => c.url).join(' · ')}`, '')
    }
  }
  return lines.join('\n')
}

async function runFit(domain, offeringName) {
  const host = hostOf(domain)
  const step1 = loadStep1(OUTPUT_DIR, host)
  if (!step1?.offerings?.length) {
    console.error(`No step-1 output for ${host}. Run this first:\n  node run.mjs ${host}`)
    process.exit(1)
  }
  const { offering, matches } = findOffering(step1.offerings, offeringName)
  if (!offering) {
    const names = (matches.length ? matches : step1.offerings).map((row) => row.name).join(', ')
    console.error(`No offering matched "${offeringName}". Available: ${names}`)
    process.exit(1)
  }

  console.log(`Solution Finder — step 3, ${offering.name} on ${host}\n`)
  const result = await fitOfferingWithAgent({
    vendor: step1.vendor || '',
    domain: host,
    offering,
    siblings: step1.offerings.map((row) => row.name),
  })
  writeJson(step3Path(OUTPUT_DIR, host), result)
  writeFileSync(resolve(OUTPUT_DIR, host, '03-fit.md'), renderFitMarkdown(result), 'utf8')
  writeTrace(
    fitTracePathFor(OUTPUT_DIR, result.domain),
    buildFitTrace({ vendor: result.vendor, domain: result.domain, result, attempts: result.attempts }),
  )
  const s = result.stats
  console.log(
    `✓ ${result.name} — ${s.goodFit} goodFit, ${s.badFit} badFit (${s.derived} derived), ` +
      `${s.citationsOk}/${s.citations} citations ok, ${s.searches} search(es), ` +
      `${(result.elapsedMs / 1000).toFixed(1)}s`,
  )
  for (const warning of result.warnings) console.log(`    ! ${warning}`)
  if (result.error) console.log(`    ! ${result.error}`)
  await flushTracing()
  console.log(`  ${step3Path(OUTPUT_DIR, host)}`)
}

function enrichFitWithProof(fit, step1) {
  if (!fit || fit.proof_points?.length) return fit
  const { offering } = findOffering(step1?.offerings || [], fit.name)
  if (!offering?.proof_points?.length) return fit
  return { ...fit, proof_points: offering.proof_points }
}

async function runDiscoverAll(domain) {
  const host = hostOf(domain)
  const step4 = loadStep4(OUTPUT_DIR, host)
  const segments = (step4?.segments || []).slice(0, 4)
  if (!segments.length) {
    console.error(`No ICP segments for ${host}. Run:\n  node run.mjs ${host} --icp`)
    process.exit(1)
  }

  console.log(`Solution Finder — step 5 batch Discover, ${segments.length} segment(s) on ${host}\n`)
  const items = []
  const preFailures = []

  for (const segment of segments) {
    try {
      const start = await startDiscoverAmbiguity({ criteria: segment.criteria, segment })
      if (start.ambiguity.ambiguous) {
        console.log(`Segment ${segment.rank} (${segment.name}) — ambiguous, use UI to answer questions.`)
        preFailures.push({ segment, step: 'ambiguity', error: 'Needs clarifying answers (use UI)' })
        continue
      }
      items.push({ segment, criteria: segment.criteria, answers: [] })
    } catch (err) {
      preFailures.push({ segment, step: 'ambiguity', error: err.message })
    }
  }

  const batch = await runBatchDiscoverRanking({ items })
  batch.preFailures = preFailures
  writeJson(step5BatchPath(OUTPUT_DIR, host), { ...batch, domain: host })
  writeFileSync(step5BatchPath(OUTPUT_DIR, host).replace(/\.json$/, '.md'), renderBatchDiscoverMarkdown(batch), 'utf8')

  console.log(`\n${batch.summary.line}${preFailures.length ? ` · ${preFailures.length} skipped in Q&A` : ''}`)
  for (const row of batch.segments) {
    if (!row.ok) {
      console.log(`  ✗ ${row.segment?.rank}. ${row.segment?.name} — ${row.error}`)
      continue
    }
    console.log(`  ✓ ${row.segment?.rank}. ${row.segment?.name} — ${row.stats.ranked} site(s) ranked`)
  }
  await flushTracing()
  console.log(`\n  ${step5BatchPath(OUTPUT_DIR, host)}`)
}

async function runDiscover(domain, rank) {
  const host = hostOf(domain)
  const step4 = loadStep4(OUTPUT_DIR, host)
  const segment = (step4?.segments || []).find((row) => row.rank === rank)
  if (!segment) {
    const ranks = (step4?.segments || []).map((row) => row.rank).join(', ')
    console.error(`No ICP segment rank ${rank} for ${host}. Available ranks: ${ranks || 'none'}`)
    console.error(`Generate first:\n  node run.mjs ${host} --icp`)
    process.exit(1)
  }

  console.log(`Solution Finder — step 5 Discover, rank ${rank} on ${host}\n`)
  console.log(`Criteria: ${segment.criteria}\n`)

  const start = await startDiscoverAmbiguity({ criteria: segment.criteria, segment })
  if (start.ambiguity.ambiguous) {
    console.log('Ambiguous — answer in the UI, or re-run after editing criteria.')
    console.log(`Reading: ${start.ambiguity.reading}`)
    for (const q of start.ambiguity.questions) {
      console.log(`\nQ: ${q.question}`)
      q.options.forEach((opt, i) => console.log(`  ${i + 1}. ${opt.label}`))
    }
    process.exit(2)
  }

  const result = await runDiscoverRanking({
    criteria: segment.criteria,
    segment,
    answers: [],
  })
  writeJson(step5Path(OUTPUT_DIR, host, rank), { ...result, domain: host })
  writeFileSync(step5Path(OUTPUT_DIR, host, rank).replace(/\.json$/, '.md'), renderDiscoverMarkdown(result), 'utf8')

  console.log(`✓ Resolved: ${result.resolvedCriteria}`)
  console.log(`  ${result.stats.ranked} ranked, ${result.stats.unranked} unranked (${(result.elapsedMs / 1000).toFixed(1)}s)\n`)
  for (const row of result.rankings) {
    console.log(`  · ${row.fitment.padEnd(8)} ${row.score ?? '—'}  ${row.address}`)
  }
  await flushTracing()
  console.log(`\n  ${step5Path(OUTPUT_DIR, host, rank)}`)
}

async function runIcp(domain) {
  const host = hostOf(domain)
  const step1 = loadStep1(OUTPUT_DIR, host)
  const fit = enrichFitWithProof(loadStep3(OUTPUT_DIR, host), step1)
  if (!fit?.name) {
    console.error(`No step-3 output for ${host}. Run fit first:\n  node run.mjs ${host} --offering <name>`)
    process.exit(1)
  }

  console.log(`Solution Finder — step 4, ${fit.name} on ${host}\n`)
  const result = await recommendIcpSegments(fit)
  writeJson(step4Path(OUTPUT_DIR, host), result)
  writeFileSync(resolve(OUTPUT_DIR, host, '04-icp.md'), renderIcpMarkdown(result), 'utf8')
  writeTrace(
    icpTracePathFor(OUTPUT_DIR, host),
    buildIcpTrace({ vendor: result.vendor, domain: result.domain, result }),
  )
  console.log(
    `✓ ${result.name} — ${result.stats.segments} ICP segment(s), ` +
      `${(result.elapsedMs / 1000).toFixed(1)}s`,
  )
  for (const row of result.segments) console.log(`    · ${row.name} (${row.axis})`)
  for (const warning of result.warnings) console.log(`    ! ${warning}`)
  if (result.error) console.log(`    ! ${result.error}`)
  await flushTracing()
  console.log(`  ${step4Path(OUTPUT_DIR, host)}`)
}

async function main() {
  loadEnvLocal(ROOT)
  await initTracing()
  const args = parseArgs(process.argv.slice(2))
  if (args.discoverAll) {
    const domain = args.vendors[0]
    if (!domain) {
      console.error('Usage: node run.mjs <domain> --discover-all')
      process.exit(1)
    }
    return runDiscoverAll(domain)
  }
  if (args.discover) {
    const domain = args.vendors[0]
    if (!domain) {
      console.error('Usage: node run.mjs <domain> --discover [--rank 1]')
      process.exit(1)
    }
    return runDiscover(domain, args.rank)
  }
  if (args.icp) {
    const domain = args.vendors[0]
    if (!domain) {
      console.error('Usage: node run.mjs <domain> --icp')
      process.exit(1)
    }
    return runIcp(domain)
  }
  if (args.offering) {
    const domain = args.vendors[0]
    if (!domain) {
      console.error('Usage: node run.mjs <domain> --offering <name>')
      process.exit(1)
    }
    return runFit(domain, args.offering)
  }

  let vendors = args.file
    ? readFileSync(resolve(process.cwd(), args.file), 'utf8').split(/\r?\n/).map(parseVendorLine).filter(Boolean)
    : args.vendors.map((domain) => ({ name: '', domain }))
  if (args.only) vendors = vendors.filter((v) => hostOf(v.domain).toLowerCase().includes(args.only))

  if (!vendors.length) {
    console.error('No vendors given. Pass domains as arguments or use --vendors <file>.')
    process.exit(1)
  }

  console.log(
    `Solution Finder — ${vendors.length} vendor(s), ${args.concurrency} at a time` +
      (tracingEnabled() ? ' · Logfire on' : ' · local traces only (set LOGFIRE_TOKEN for Logfire)') +
      '\n',
  )
  const startedAt = Date.now()

  const results = await mapWithConcurrency(vendors, args.concurrency, async (vendor) => {
    const label = vendor.name || hostOf(vendor.domain)
    try {
      const result = await researchVendorWithAgent(vendor)
      writeTrace(
        tracePathFor(OUTPUT_DIR, result.domain),
        buildTrace({ vendor: vendor.name, domain: result.domain, result, attempts: result.attempts }),
      )
      const s = result.stats
      console.log(
        `✓ ${label} — ${result.offerings.length} offering(s), ${s.proofPoints} proof point(s), ` +
          `${s.citationsOk}/${s.citations} citations ok, ${s.searches} search(es), ` +
          `${(result.elapsedMs / 1000).toFixed(1)}s`,
      )
      for (const warning of result.warnings) console.log(`    ! ${warning}`)
      writeJson(resolve(OUTPUT_DIR, result.domain, '01-offerings.json'), result)
      return result
    } catch (err) {
      console.log(`✗ ${label} — ${err.message}`)
      const failed = {
        domain: hostOf(vendor.domain),
        vendor: vendor.name,
        mode: 'agent',
        offerings: [],
        sources: [],
        stats: {},
        error: err.message,
        warnings: [],
      }
      writeJson(resolve(OUTPUT_DIR, failed.domain, '01-offerings.json'), failed)
      return failed
    }
  })

  writeJson(resolve(OUTPUT_DIR, 'offerings.json'), {
    generatedAt: new Date().toISOString(),
    mode: 'agent',
    vendorCount: results.length,
    results,
  })
  writeFileSync(resolve(OUTPUT_DIR, 'offerings.md'), renderMarkdown(results), 'utf8')

  const ok = results.filter((r) => !r.error)
  const total = ok.reduce((sum, r) => sum + r.offerings.length, 0)
  await flushTracing()
  console.log(`\nDone in ${((Date.now() - startedAt) / 1000).toFixed(1)}s — ${total} offering(s) across ${ok.length}/${results.length} vendors`)
  console.log(`  ${resolve(OUTPUT_DIR, 'offerings.md')}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

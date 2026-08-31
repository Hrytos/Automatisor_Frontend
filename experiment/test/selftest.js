#!/usr/bin/env node
/**
 * Deterministic checks — no LLM calls, no cost, seconds to run.
 *
 * These cover what must hold regardless of what any model returns: account grouping,
 * scope tagging, prompt rules, and report structure. The model's judgement is tested
 * by running real criteria; this is the layer underneath, where a silent regression
 * would poison every run.
 *
 *   node experiment/selftest.js
 */
import { loadAccounts, renderAccount, renderAccountBlock, renderCorpus, renderSiteBlock } from '../code/corpus.js'
import { FREE_TEXT_OPTION, findAnswerConflicts, renderClarifications, settleConflict, verifyColliding } from '../code/ambiguity.js'
import { synthesizeCriteria } from '../code/synthesize.js'
import { CHUNK_SIZE, HIGH_AT, MEDIUM_AT, bandFor, batches, isSelfArguing, rankByAccount, readScore } from '../code/rank.js'
import { buildReport } from '../code/report.js'
import { readPrompt } from '../code/env.js'
import { usage } from '../code/openai.js'
import { BAND_COLOR, bold, dim, green, red, table } from '../code/render.js'

let passed = 0
const failures = []

function check(name, fn) {
  try {
    const problem = fn()
    if (problem) {
      failures.push(`${name}: ${problem}`)
      console.log(`  ${red('FAIL')} ${name}`)
      console.log(dim(`       ${problem}`))
    } else {
      passed += 1
      console.log(`  ${green('pass')} ${dim(name)}`)
    }
  } catch (err) {
    failures.push(`${name}: threw ${err.message}`)
    console.log(`  ${red('FAIL')} ${name} — threw ${err.message}`)
  }
}

const data = await loadAccounts()

console.log(`\n${bold('Corpus, grouped by account')}`)
check('accounts and sites both load', () => (data.accounts.length && data.sites.length ? '' : 'corpus is empty'))
check('every site belongs to exactly one account', () => {
  const seen = new Map()
  for (const account of data.accounts) {
    for (const site of account.sites) {
      if (seen.has(site.siteId)) return `${site.address} appears under two accounts`
      seen.set(site.siteId, account.accountId)
    }
  }
  return seen.size === data.sites.length ? '' : `${data.sites.length - seen.size} site(s) unattached`
})
check('no account is empty', () => {
  const empty = data.accounts.filter((a) => !a.sites.length)
  return empty.length ? `${empty.length} account(s) have no sites` : ''
})
check('no fact carries an empty description', () => {
  for (const site of data.sites) for (const f of site.facts) if (!f.text.trim()) return `empty fact at ${site.address}`
  return ''
})

console.log(`\n${bold('Splitting by account costs nothing extra')}`)
check('the account blocks partition the corpus without duplication', () => {
  const whole = renderCorpus(data).length
  const summed = data.accounts.reduce((n, a) => n + renderAccount(a).length, 0)
  const overhead = summed - whole
  // only the join separators differ
  return Math.abs(overhead) > data.accounts.length * 4 ? `${overhead} chars of overhead` : ''
})

console.log(`\n${bold('Scope tagging')}`)
check('every research line carries a scope tag', () => {
  const bad = renderCorpus(data)
    .split('\n')
    .filter((l) => l.startsWith('  '))
    .filter((l) => !/^ {2}\[(SITE|ACCOUNT) /.test(l))
  return bad.length ? `${bad.length} untagged line(s), e.g. ${bad[0].slice(0, 80)}` : ''
})
check('an account block never carries a SITE tag', () =>
  renderAccountBlock(data.accounts[0]).includes('[SITE ') ? 'account block contains a SITE tag' : '',
)
check('a site block carries only its own address', () => {
  const site = data.sites[0]
  const tags = new Set()
  for (const line of renderSiteBlock(site).split('\n')) {
    const m = line.match(/^ {2}\[SITE ([^\]]+)\]/)
    if (m) tags.add(m[1])
  }
  return tags.size > 1 ? `block mixes tags: ${[...tags].join(' / ')}` : ''
})
check('an account render contains its own sites and no others', () => {
  const account = data.accounts.find((a) => a.sites.length > 1)
  const rendered = renderAccount(account)
  for (const site of account.sites) if (!rendered.includes(`[SITE ${site.address}]`)) return `${site.address} missing`
  const foreign = data.sites.find((s) => s.accountId !== account.accountId && rendered.includes(`[SITE ${s.address}]`))
  return foreign ? `leaked ${foreign.address}` : ''
})

console.log(`\n${bold('Requests')}`)
// The criteria used to be wrapped in a standing request ("Assign each of my sites a confidence of
// High, Medium or Low... Ask me all clarifying questions"). That wrapper fought both prompts it
// was injected into: it demanded questions where ambiguity.md starts from zero, and it demanded a
// band where rank.md asks for a 0-1 score. 7.1% of findings ended up narrating a band. The
// criteria is now passed as the user's own words and each prompt owns its own instructions.
check('no prompt asks the ranker for a band instead of a score', () => {
  const rank = readPrompt('rank.md')
  if (/assign .{0,30}confidence of High, Medium or Low/i.test(rank)) return 'rank.md still asks for a band'
  return /"score"/.test(rank) ? '' : 'rank.md no longer asks for a score'
})
check('the ranking prompt does NOT ask for clarification', () =>
  /clarifying questions/i.test(readPrompt('rank.md')) ? 'still asks at ranking time' : '',
)
check('the standing-request wrapper is gone for good', () => {
  for (const f of ['ambiguity.md', 'rank.md', 'conflicts.md', 'synthesize.md']) {
    if (/Ask me all clarifying questions/i.test(readPrompt(f))) return `${f} still carries the old wrapper`
  }
  return ''
})
check('clarifications render as Q/A pairs', () => {
  const out = renderClarifications([{ question: 'What counts?', answer: 'Full cases' }])
  return out === 'Q: What counts?\nA: Full cases' ? '' : `unexpected shape: ${out}`
})
check('no answers renders empty, not "undefined"', () =>
  renderClarifications([]) === '' && renderClarifications(undefined) === '' ? '' : 'leaks a value',
)
check('synthesis with no answers costs nothing', () => {
  const before = usage.calls
  synthesizeCriteria('x', [])
  return usage.calls === before ? '' : 'made an LLM call for zero answers'
})
check('conflict check with no answers costs nothing', () => {
  const before = usage.calls
  findAnswerConflicts('x', [])
  return usage.calls === before ? '' : 'made an LLM call for zero answers'
})
check('settleConflict drops colliding answers and keeps the settlement', () => {
  const answers = [
    { question: 'Q1', answer: 'site-only' },
    { question: 'Q2', answer: 'footprint' },
    { question: 'Q3', answer: 'apply account to every site' },
  ]
  const settled = settleConflict(answers, [{ question: 'Which wins?', answer: 'site-only wins' }], [0, 2])
  if (settled.length !== 2) return `expected 2 answers, got ${settled.length}`
  if (settled[0].answer !== 'footprint') return 'kept the wrong non-colliding answer'
  if (settled[1].answer !== 'site-only wins' || !settled[1].settlement) return 'settlement missing'
  return ''
})
// The failure this guards: a pallet-jack run where the model named all three answers as
// colliding, so the definition of "single" was deleted along with the two evidence answers
// that actually clashed, and 40 sites moved from Low to Medium against a criteria the user
// never gave.
const palletAnswers = [
  { question: 'What does single mean?', answer: 'One-pallet capacity; manual or powered equipment both qualify' },
  { question: 'Whose document counts?', answer: 'Explicit account-level evidence qualifies every site in the account' },
  { question: 'Whose document counts?', answer: 'Only an explicit statement in the individual site record qualifies' },
]
const palletWhy =
  'Answer 2 says explicit account-level evidence qualifies every site in the account, while ' +
  'answer 3 says only an explicit statement in the individual site record qualifies.'

check('an answer the collision explanation never mentions is kept', () => {
  const verified = verifyColliding([0, 1, 2], palletAnswers, palletWhy)
  if (verified.includes(0)) return 'the "single" definition was still marked as colliding'
  return verified.length === 2 && verified.includes(1) && verified.includes(2)
    ? ''
    : `expected the two evidence answers, got [${verified.join(', ')}]`
})

check('the definition survives the settlement it was never part of', () => {
  const verified = verifyColliding([0, 1, 2], palletAnswers, palletWhy)
  const settled = settleConflict(palletAnswers, [{ question: 'Which wins?', answer: 'Site record only' }], verified)
  const kept = settled.map((a) => a.answer).join(' | ')
  return kept.includes('One-pallet capacity') ? '' : `definition lost: ${kept}`
})

check('answers the explanation does quote stay in the collision', () => {
  const verified = verifyColliding([1, 2], palletAnswers, palletWhy)
  return verified.length === 2 ? '' : `dropped a genuinely colliding answer: [${verified.join(', ')}]`
})

check('falls back to the model list when it cannot verify two', () => {
  const verified = verifyColliding([0, 1], palletAnswers, 'These two rules cannot both hold.')
  return verified.length === 2 ? '' : 'blocked a settlement instead of falling back'
})

check('settleConflict with no indexes just appends', () => {
  const settled = settleConflict([{ question: 'Q1', answer: 'a' }], [{ question: 'Q2', answer: 'b' }], [])
  return settled.length === 2 && settled[1].answer === 'b' ? '' : 'append path broken'
})

console.log(`\n${bold('Scoring')}`)
check('the band cut points are where the rubric says', () => {
  if (bandFor(1) !== 'High' || bandFor(HIGH_AT) !== 'High') return 'top of the range is not High'
  if (bandFor(HIGH_AT - 0.05) !== 'Medium' || bandFor(MEDIUM_AT) !== 'Medium') return 'middle is not Medium'
  if (bandFor(MEDIUM_AT - 0.05) !== 'Low' || bandFor(0) !== 'Low') return 'bottom is not Low'
  return ''
})
check('scores snap to the 0.05 steps the prompt asks for', () => {
  if (readScore(0.7999) !== 0.8) return `0.7999 became ${readScore(0.7999)}`
  if (readScore(0.62) !== 0.6) return `0.62 became ${readScore(0.62)}`
  if (readScore('0.45') !== 0.45) return 'a numeric string was rejected'
  return ''
})
// A missing score means the model did not answer. Reading it as 0 would invent a verdict of
// "no evidence" for what is actually "no reply" — the bug we fixed twice elsewhere.
check('an unusable score is null, never zero', () => {
  for (const bad of [undefined, null, '', 'high', NaN, -0.1, 1.4, {}]) {
    if (readScore(bad) !== null) return `${JSON.stringify(bad)} became ${readScore(bad)}`
  }
  return ''
})

// 1100 Mill Rd wrote "is below the 100,000-square-foot threshold? No: 187,342 is above" and
// scored 0.75 while its own text concluded the criteria was met — in seven runs out of seven.
check('an evidence field that argues with itself is rejected', () => {
  const bad = [
    'The size is below the 100,000-square-foot threshold? No: 187,342 square feet is above.',
    'That figure is under the minimum? Actually it is over.',
  ]
  for (const e of bad) if (!isSelfArguing(e)) return `missed: ${e.slice(0, 40)}`
  return ''
})
check('an ordinary finding is not rejected', () => {
  const fine = [
    'The Facility Profile gives 187,342 square feet, above the threshold, but does not state that this is the entire-building footprint.',
    'Nothing in this site research names pallet-jack equipment; the only handling detail is forklift-based trailer loading.',
    'No outbound case-pick volume, floor-stacked or no-rack pick face, or 80% share is documented.',
  ]
  for (const e of fine) if (isSelfArguing(e)) return `false positive: ${e.slice(0, 40)}`
  return isSelfArguing('') || isSelfArguing(undefined) ? 'empty evidence flagged' : ''
})

console.log(`\n${bold('Batching')}`)
check('every site lands in exactly one call', () => {
  const seen = new Set()
  for (const unit of batches(data.accounts)) {
    for (const site of unit.sites) {
      if (seen.has(site.siteId)) return `${site.address} is in two calls`
      seen.add(site.siteId)
    }
  }
  return seen.size === data.sites.length ? '' : `${data.sites.length - seen.size} site(s) never batched`
})
check('no call exceeds the chunk size', () => {
  const over = batches(data.accounts).filter((u) => u.sites.length > CHUNK_SIZE)
  return over.length ? `${over.length} call(s) over ${CHUNK_SIZE}` : ''
})
check('a call never mixes two accounts', () => {
  for (const unit of batches(data.accounts)) {
    const foreign = unit.sites.find((s) => s.accountId !== unit.account.accountId)
    if (foreign) return `${foreign.address} batched under ${unit.account.name}`
  }
  return ''
})
// 151 and 251 Allen Distribution Dr quote the same campus figure. Split across two calls they
// came back Medium and Low; same street must mean same call.
check('one account\'s addresses on the same street stay in one call', () => {
  const streetOf = (address) =>
    String(address).toLowerCase().split(',').slice(0, 2).join(',').replace(/^\d+\s*/, '').replace(/^(n|s|e|w|ne|nw|se|sw)\.?\s+/, '')

  // Keyed by account too: calls never mix accounts, so two companies on one street are not a
  // split worth flagging (3455 and 3419 Ritner Hwy belong to different operators).
  const streets = new Map()
  batches(data.accounts).forEach((unit, index) => {
    for (const site of unit.sites) {
      const key = `${unit.account.accountId}|${streetOf(site.address)}`
      if (!streets.has(key)) streets.set(key, { calls: new Set(), count: 0 })
      streets.get(key).calls.add(index)
      streets.get(key).count += 1
    }
  })

  for (const [key, { calls, count }] of streets) {
    // Only a street with more addresses than a whole call is allowed to span calls.
    if (calls.size > 1 && count <= CHUNK_SIZE) return `${key} spans ${calls.size} calls`
  }
  return ''
})

/**
 * The re-ask, driven by a stubbed model rather than a real one: no API call, no cost, and it
 * proves the path instead of waiting for a real drop to happen to occur.
 *
 * Asked for 15 sites the model sometimes returns 14 — cleanly, nothing truncated. It happened in
 * a third of runs at 30 sites per call and about one in five at 15, so the recovery matters more
 * than the chunk size.
 */
const retryCheck = await (async () => {
  const account = { ...data.accounts.find((a) => a.sites.length >= 5) }
  account.sites = account.sites.slice(0, 5)
  const dropped = account.sites[2].address

  const realFetch = globalThis.fetch
  let calls = 0
  const asked = []
  globalThis.fetch = async (_url, options) => {
    calls += 1
    const prompt = JSON.parse(options.body).messages[0].content
    const got = account.sites.filter((s) => prompt.includes(`SITE-LEVEL RESEARCH: ${s.address}`))
    asked.push(got.length)
    const answering = calls === 1 ? got.filter((s) => s.address !== dropped) : got
    return {
      ok: true,
      json: async () => ({
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
          sites: answering.map((s) => ({ site: s.address, score: 0.1, evidence: 'stub' })),
        }) } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      }),
    }
  }

  try {
    const out = await rankByAccount({ resolved: 'x', data: { accounts: [account] }, onProgress: () => {} })
    if (calls !== 2) return `expected a follow-up call, made ${calls}`
    if (asked[1] !== 1) return `follow-up asked about ${asked[1]} sites, expected only the missing one`
    if (out.missing !== 0) return `${out.missing} site(s) still unranked after the follow-up`
    const row = out.results.find((r) => r.address === dropped)
    return row && !row.unranked ? '' : 'the dropped site did not come back with a verdict'
  } finally {
    globalThis.fetch = realFetch
  }
})()
check('a site missing from a reply is asked for again, and recovered', () => retryCheck)
// Rung 3: when the group re-ask drops them a second time, each is asked on its own. A solo reply
// is very hard to skip, which is what makes "every site gets a score" true rather than aspirational.
const ladderCheck = await (async () => {
  const account = { ...data.accounts.find((a) => a.sites.length >= 5) }
  account.sites = account.sites.slice(0, 5)
  const stubborn = [account.sites[1].address, account.sites[3].address]

  const realFetch = globalThis.fetch
  const sizes = []
  globalThis.fetch = async (_url, options) => {
    const prompt = JSON.parse(options.body).messages[0].content
    const got = account.sites.filter((s) => prompt.includes(`SITE-LEVEL RESEARCH: ${s.address}`))
    sizes.push(got.length)
    const answering = got.length > 1 ? got.filter((s) => !stubborn.includes(s.address)) : got
    return {
      ok: true,
      json: async () => ({
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
          sites: answering.map((s) => ({ site: s.address, score: 0.35, evidence: 'stub' })),
        }) } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      }),
    }
  }

  try {
    const out = await rankByAccount({ resolved: 'x', data: { accounts: [account] }, onProgress: () => {} })
    if (out.missing !== 0) return `${out.missing} site(s) unranked after the solo calls`
    if (sizes.slice(-2).some((n) => n !== 1)) return `expected two solo calls, asked [${sizes.join(', ')}]`
    const recovered = stubborn.map((a) => out.results.find((r) => r.address === a))
    return recovered.every((r) => r && r.score === 0.35) ? '' : 'a stubborn site came back without its score'
  } finally {
    globalThis.fetch = realFetch
  }
})()
check('a site skipped twice is asked for on its own, and recovered', () => ladderCheck)

// The score that arrives with a self-arguing finding is the one written before the model
// corrected itself, so it must never be kept. 1100 Mill Rd returned 0.75 Medium alongside text
// concluding both required elements were met.
const selfArgueRescue = await (async () => {
  const account = { ...data.accounts.find((a) => a.sites.length >= 3) }
  account.sites = account.sites.slice(0, 3)
  const wobbler = account.sites[1].address

  const realFetch = globalThis.fetch
  let call = 0
  const asked = []
  globalThis.fetch = async (_url, options) => {
    call += 1
    const prompt = JSON.parse(options.body).messages[0].content
    const got = account.sites.filter((s) => prompt.includes(`SITE-LEVEL RESEARCH: ${s.address}`))
    asked.push(got.length)
    return {
      ok: true,
      json: async () => ({
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
          sites: got.map((s) => ({
            site: s.address,
            // First pass only: the wobbler argues with itself and reports the pre-correction score.
            score: s.address === wobbler && call === 1 ? 0.75 : 0.9,
            evidence: s.address === wobbler && call === 1
              ? 'The size is below the 100,000-square-foot threshold? No: 187,342 is above it.'
              : 'stub',
          })),
        }) } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      }),
    }
  }

  try {
    const out = await rankByAccount({ resolved: 'x', data: { accounts: [account] }, onProgress: () => {} })
    const row = out.results.find((r) => r.address === wobbler)
    if (!row) return 'the wobbling site vanished from the results'
    if (row.score === 0.75) return 'kept the score written before the model corrected itself'
    if (row.unranked) return 'the re-ask did not recover the site'
    if (row.score !== 0.9) return `recovered with ${row.score}, expected the clean 0.9`
    if (/\?/.test(row.evidence)) return 'a self-arguing finding survived into the report'
    if (call < 2) return 'no follow-up call was made'
    return out.missing === 0 ? '' : `${out.missing} site(s) unranked`
  } finally {
    globalThis.fetch = realFetch
  }
})()
check('a self-arguing finding is rejected and re-asked, not scored', () => selfArgueRescue)

// If it argues with itself every single time, the site must end up visibly Unranked rather than
// carrying a number nobody can trust.
const selfArgueGiveUp = await (async () => {
  const account = { ...data.accounts.find((a) => a.sites.length >= 3) }
  account.sites = account.sites.slice(0, 3)
  const wobbler = account.sites[0].address

  const realFetch = globalThis.fetch
  globalThis.fetch = async (_url, options) => {
    const prompt = JSON.parse(options.body).messages[0].content
    const got = account.sites.filter((s) => prompt.includes(`SITE-LEVEL RESEARCH: ${s.address}`))
    return {
      ok: true,
      json: async () => ({
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
          sites: got.map((s) => ({
            site: s.address,
            score: 0.75,
            evidence: s.address === wobbler ? 'Is it below the threshold? No, it is above.' : 'stub',
          })),
        }) } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      }),
    }
  }

  try {
    const out = await rankByAccount({ resolved: 'x', data: { accounts: [account] }, onProgress: () => {} })
    const row = out.results.find((r) => r.address === wobbler)
    if (!row) return 'the site vanished entirely'
    if (row.score != null) return `scored ${row.score} despite never giving a usable answer`
    if (row.confidence !== 'Unranked') return `reported as ${row.confidence}, expected Unranked`
    return out.missing === 1 ? '' : `missing count was ${out.missing}, expected 1`
  } finally {
    globalThis.fetch = realFetch
  }
})()
check('a finding that always argues with itself ends Unranked, never scored', () => selfArgueGiveUp)

console.log(`\n${bold('Prompt rules')}`)
for (const [file, required] of [
  ['ambiguity.md', ['{{CRITERIA}}', '{{CORPUS}}', '{{SITE_COUNT}}', '{{ACCOUNT_COUNT}}']],
  ['rank.md', ['{{CRITERIA}}', '{{ACCOUNT}}', '{{ACCOUNT_NAME}}', '{{SITE_COUNT}}']],
  ['synthesize.md', ['{{CRITERIA}}', '{{QA}}']],
  ['conflicts.md', ['{{CRITERIA}}', '{{QA}}']],
]) {
  check(`${file} has every placeholder it needs`, () => {
    const missing = required.filter((p) => !readPrompt(file).includes(p))
    return missing.length ? `missing ${missing.join(', ')}` : ''
  })
}
// The check above proves a prompt has the placeholders it needs. This one proves it has no
// others: an unwired {{PLACEHOLDER}} is not caught anywhere else and would be sent to the model
// as literal text.
for (const [file, supplied] of [
  ['ambiguity.md', ['CRITERIA', 'CORPUS', 'SITE_COUNT', 'ACCOUNT_COUNT']],
  ['rank.md', ['CRITERIA', 'ACCOUNT', 'ACCOUNT_NAME', 'SITE_COUNT']],
  ['synthesize.md', ['CRITERIA', 'QA']],
  ['conflicts.md', ['CRITERIA', 'QA']],
]) {
  check(`${file} has no placeholder the code never fills`, () => {
    const declared = [...new Set((readPrompt(file).match(/\{\{([A-Z_]+)\}\}/g) || []))]
      .map((p) => p.slice(2, -2))
    const orphans = declared.filter((d) => !supplied.includes(d))
    return orphans.length ? `nothing fills ${orphans.map((o) => `{{${o}}}`).join(', ')}` : ''
  })
}

for (const [name, file, re] of [
  ['ambiguity starts from zero questions', 'ambiguity.md', /start from zero questions/i],
  ['ambiguity demands named movable sites', 'ambiguity.md', /name the sites that land in a different band/i],
  ['ambiguity skips plainly-stated properties', 'ambiguity.md', /property the research states plainly/i],
  // "report" means the markdown file we write; the source material is "research".
  ['ambiguity calls the source material research', 'ambiguity.md', /^(?!.*\breports?\b).*$/s],
  ['ambiguity forbids ranking by sales fit', 'ambiguity.md', /buying likelihood|operational priority/i],
  // Runs kept spending a question slot on "should this be bands, a rank, or a percentage?" —
  // the output shape is fixed by rank.md, so it is never the user's decision.
  ['ambiguity forbids asking about output format', 'ambiguity.md', /do not ask how to express the answer/i],
  ['rank forbids account-as-site attribution', 'rank.md', /never describe account-tagged text as site-specific/i],
  ['rank says the account block is shared context', 'rank.md', /shared context for all these sites, not evidence about any one/i],
  ['rank warns against same-answer-for-the-account', 'rank.md', /two sites of the same account can and often do differ/i],
  ['rank allows an all-Low result', 'rank.md', /a ranking is not a quota/i],
  ['rank caps "not contradicted" near zero', 'rank.md', /not contradicted.{0,40}never earns more than/is],
  ['rank states all research is current', 'rank.md', /all research is current/i],
  ['rank High requires site-tagged evidence', 'rank.md', /every.{0,40}required element.{0,80}\[SITE/is],
  ['rank forbids campus size as named-address High', 'rank.md', /campus.{0,40}do not establish the named address/is],
  ['rank caps account-only evidence below the top band', 'rank.md', /\[ACCOUNT.{0,20}\].{0,40}never carry a site above/is],
  ['ambiguity forbids questions that can contradict', 'ambiguity.md', /do not ask questions that can contradict/i],
  ['conflicts asks rather than picking a winner', 'conflicts.md', /forbidden: resolving the collision yourself/i],
  ['conflicts returns colliding answer numbers', 'conflicts.md', /colliding_answer_numbers/i],
  ['conflicts options must fully settle', 'conflicts.md', /no further conflict remains/i],
  ['synthesize does not pick a stricter winner', 'synthesize.md', /do not prefer a ["“]stricter["”] reading/i],
  ['synthesize forbids replacing the subject', 'synthesize.md', /never\s+let\s+an\s+answer\s+replace\s+the\s+subject/is],
  // A run put "That figure is below the threshold? No—it exceeds 100,000" in an evidence field,
  // and returned Low for a site whose own text said the size qualified.
  ['rank forbids self-questioning in evidence', 'rank.md', /no questions to yourself/i],
  ['rank forbids mid-sentence reversals', 'rank.md', /no mid-sentence reversals/i],
  ['rank binds the score to the evidence text', 'rank.md', /`score` is the conclusion of/i],
  ['rank defines the scoring scale', 'rank.md', /how strongly this site's own research establishes/i],
  ['rank asks for 0.05 steps', 'rank.md', /steps of \*\*0\.05\*\*/i],
  ['rank warns against clustering scores', 'rank.md', /do not cluster/i],
  // 17 of 30 top-band scores admitted a gap in their own evidence. "logistics hub" scored 0.90
  // against a criteria demanding a site be *explicitly identified as* a distribution center.
  ['rank stops the vocabulary rule at explicit wording', 'rank.md', /stops where the criteria asks for the wording itself/i],
  ['rank makes a named gap justify its score', 'rank.md', /if you write the word "gap", justify the score/i],
  ['rank forbids treating our own criteria as a search string', 'rank.md', /not a phrase the research must contain/i],
  // Three runs in a row supplied or withheld a qualifier the research never addressed:
  // "electric pallet jack" upgraded to "walkie", 40M cartons refused against 2M cases, and
  // pallets-per-day accepted as partial evidence of annual case volume.
  ['rank forbids supplying an unstated qualifier', 'rank.md', /do not supply a qualifier the research never states/i],
  ['rank forbids refusing on vocabulary alone', 'rank.md', /do not withhold a match over vocabulary/i],
  ['rank forbids a different measure as partial evidence', 'rank.md', /do not accept a different measure as partial evidence/i],
  // The 0.45 anchor used to describe "case picking documented, threshold has no figure" — the
  // exact case the anti-quota rule forbids above 0.4. The anchor won, and a site whose own
  // evidence said the threshold was "missing" scored 0.45 Medium.
  ['rank reserves the middle band for imprecision, not absence', 'rank.md', /for imprecision, never for absence/i],
  // 251 Allen Distribution Dr scored 0.95 quoting "individual areas as 124,197 and 457,941"
  // while 151, in the same reply, scored 0.45 for "does not state Building 17's footprint".
  ['rank lets a stated breakdown establish a threshold', 'rank.md', /stated breakdown or range can establish a threshold/i],
  // 187,342 sqft was called "below the 100,000-square-foot threshold".
  ['rank demands the threshold comparison be checked', 'rank.md', /check the comparison before you write it/i],
  // Five 1.00 scores rested entirely on one shared [ACCOUNT] sentence.
  ['rank keeps borrowed account text out of the top row', 'rank.md', /borrowed text cannot reach 0\.95/i],
  ['rank demands consistency within one reply', 'rank.md', /be consistent within this reply/i],
  // Sites were held at 0.75 for not containing the criteria's own phrasing.
  ['rank makes the search-string rule binding, not a preference', 'rank.md', /this is not a soft preference/i],
  // --auto takes option 1 everywhere; option 1 of one question was "exactly one physical pallet
  // jack is used at the site", which no research in the corpus could ever evidence.
  ['ambiguity orders the most plausible reading first', 'ambiguity.md', /option 1 is the most plausible reading/i],
  // A "single pallet jack" definition answer was swept into an evidence-scope collision.
  ['conflicts names only answers it can quote', 'conflicts.md', /name an answer only if your `why` sentence quotes it/i],
  // "Account volume may also qualify a site" was synthesized into "only account-wide volume
  // qualifies", which sent the corpus's best-evidenced site to Low.
  ['synthesize forbids an added path swallowing the original', 'synthesize.md', /an answer that widens must not narrow/i],
  ['rank writes evidence before it scores', 'rank.md', /`evidence` before `score`/i],
  // An option reading "cartons, units or packages, even when the research does not call them
  // cases" let a manufacturing plant reporting bottle servings score 0.95 against a criteria
  // about annual CASE volume. An option may narrow the subject; it may never widen the unit.
  ['ambiguity options keep the criteria unit', 'ambiguity.md', /every option must keep the criteria's own unit/i],
  // 40M outbound cartons against a criteria demanding "an explicit annual case count" was filed
  // as a different measure and scored 0.30 — the same bucket as pallets-per-day. A carton is a
  // case; only the word differs, and an explicit-wording gap floors at 0.60.
  ['rank separates a different word from a different measure', 'rank.md', /a different word is not a different measure/i],
  ['rank floors a vocabulary gap at 0.60', 'rank.md', /never below 0\.60.{0,60}demands the exact word/is],
  ['ambiguity gives the read-it-back test', 'ambiguity.md', /read the option back as if it were the whole criteria/i],
  // 60 Central Blvd (414,960 sqft, explicit DC) scored 0.70 because the research "does not
  // specifically state whether that building-area figure includes offices". Four times the
  // threshold — no office allowance reaches it. The criteria's measurement phrase was read as a
  // further fact to prove.
  ['rank closes a threshold once a figure clears it', 'rank.md', /figure that clears the threshold settles the threshold/i],
  // The threshold rule out-shouted the campus rule: 650 Allen Rd scored 0.95 / 0.50 / 0.35 across
  // three identical runs on one sentence, "the Carlisle campus includes a 500,000-square-foot
  // building". Attribution has to be a gate the threshold rule runs after, not a caveat inside it.
  ['rank gates the threshold rule behind attribution', 'rank.md', /attribution comes first/i],
  ['rank says an untied figure is unestablished', 'rank.md', /does not become about it by being large/i],
  ['rank forbids docking for what a figure includes', 'rank.md', /did not confirm what a figure includes or excludes/i],
]) {
  check(name, () => (re.test(readPrompt(file)) ? '' : 'rule absent from prompt'))
}

console.log(`\n${bold('Prompt structure')}`)
// OpenAI's guidance for this model family: identity, then instructions, then examples, then the
// variable context last. Static text first is also what makes the prefix cacheable across the
// eight ranking calls in a run.
for (const file of ['rank.md', 'ambiguity.md', 'conflicts.md', 'synthesize.md']) {
  check(`${file} opens with an identity block`, () =>
    readPrompt(file).startsWith('<identity>') ? '' : 'does not start with <identity>',
  )
  check(`${file} declares its output format`, () =>
    /<output_format>/.test(readPrompt(file)) ? '' : '<output_format> section missing',
  )
  check(`${file} puts variable context after the instructions`, () => {
    const text = readPrompt(file)
    const firstPlaceholder = text.search(/\{\{/)
    const instructions = text.indexOf('<instructions>')
    if (firstPlaceholder === -1 || instructions === -1) return ''
    return firstPlaceholder > instructions ? '' : 'a placeholder appears before <instructions>'
  })
}
// The negative example in rank.md used to quote 187,342 sqft — the real size of 1100 Mill Rd in
// the corpus. A run reproduced the banned sentence on that exact address and scored it 0.10.
check('rank.md quotes no square-footage figure from the live corpus', () => {
  const hits = ['187,342', '582,138', '124,197', '457,941', '414,960', '400,000'].filter((n) => readPrompt('rank.md').includes(n))
  return hits.length ? `uses corpus figure(s) ${hits.join(', ')} — a negative example gets copied` : ''
})

// A model generates left to right, so a schema listing "score" first makes the model pick the
// number and then write a justification for it — the exact inversion the prompt forbids.
check('the output schema puts evidence ahead of score', () => {
  const spec = readPrompt('rank.md').split('</output_format>')[0]
  const e = spec.indexOf('"evidence"')
  const s = spec.indexOf('"score"')
  if (e === -1 || s === -1) return 'schema is missing evidence or score'
  return e < s ? '' : 'score is emitted before evidence'
})

console.log(`\n${bold('Report')}`)
const SCORE_FOR = { High: 0.9, Medium: 0.5, Low: 0.1, Unranked: null }
const sample = (band, address) => ({
  siteId: address, address, accountName: 'Acme',
  confidence: band, score: SCORE_FOR[band],
  evidence: `The Picking section records case picking at ${address}; the share is unstated, so it stays at ${band}.`,
})
const ranking = { results: [sample('High', 'A St'), sample('Medium', 'B St'), sample('Low', 'C St')], missing: 0 }
const report = buildReport({
  criteria: 'test criteria',
  ambiguity: { ambiguous: true, considered: [] },
  answers: [{ question: 'Q1?', answer: 'A1' }],
  synthesis: { resolved: 'test criteria, resolved', assumptions: [] },
  ranking,
  stats: { 'LLM calls': 8 },
})
check('report opens with the criteria the user typed', () =>
  report.startsWith('## The criteria you asked for') && report.includes('test criteria')
    ? ''
    : 'the criteria is not at the top of the report',
)
check('report carries the Q/A block', () => (report.includes('Q: Q1?') ? '' : 'answers missing'))
check('report shows the criteria that was ranked', () =>
  report.includes('test criteria, resolved') ? '' : 'resolved criteria missing',
)
check('report does not rewrite a collision after the fact', () =>
  report.includes('**Conflict resolved:**') ? 'silent conflict rewrite still in the report' : '',
)
check('ranking line counts every band', () =>
  report.includes('1 High → 1 Medium → 1 Low, across 3 ranked sites') ? '' : 'ranking line wrong',
)
check('a site record carries exactly two fields', () => {
  const stale = ['Counter-evidence', 'Data gaps', '**Net:**'].filter((k) => report.includes(k))
  return stale.length ? `old schema still rendered: ${stale.join(', ')}` : ''
})
check('Low sites are compact, not full sections', () =>
  report.includes('- **C St**') && !report.includes('### 3. C St') ? '' : 'Low not compacted',
)
check('unranked sites are excluded from the band counts', () => {
  const withGap = buildReport({
    criteria: 'x', ambiguity: { ambiguous: false, considered: [] }, answers: [], synthesis: null,
    ranking: { results: [...ranking.results, { ...sample('Low', 'D St'), confidence: 'Unranked' }], missing: 1 },
    stats: {},
  })
  if (!withGap.includes('across 3 ranked sites')) return 'unranked counted as ranked'
  if (!withGap.includes('1 site(s) returned no verdict')) return 'unranked count not surfaced'
  if (!withGap.includes('## Not ranked')) return 'no unranked section'
  return ''
})
check('a no-questions run explains why nothing was asked', () => {
  const quiet = buildReport({
    criteria: 'x',
    ambiguity: { ambiguous: false, reading: 'one plain reading', considered: ['rejected a scope question'] },
    answers: [], synthesis: null, ranking, stats: {},
  })
  if (!quiet.includes('No clarifying questions were needed')) return 'silent on why'
  return quiet.includes('Considered and rejected') ? '' : 'rejected readings not shown'
})

console.log(`\n${bold('Terminal rendering')}`)
check('BAND_COLOR tolerates every band, including Unranked', () => {
  for (const band of ['High', 'Medium', 'Low', 'Unranked', 'Nonsense', undefined]) {
    if (typeof BAND_COLOR[band] !== 'function') return `BAND_COLOR[${band}] is not a function`
  }
  return ''
})
check('the results table renders a mixed set without throwing', () => {
  table([sample('High', 'A St'), { ...sample('Low', 'D St'), confidence: 'Unranked' }], [
    { header: 'CONFIDENCE', render: (r) => BAND_COLOR[r.confidence](r.confidence) },
    { header: 'SITE', render: (r) => r.address },
  ])
  return ''
})
check('the free-text option is flagged', () => (FREE_TEXT_OPTION.freeText === true ? '' : 'flag missing'))

const total = passed + failures.length
console.log(`\n${failures.length ? red(`${passed}/${total} passed`) : green(`${passed}/${total} passed`)}`)
if (failures.length) {
  for (const f of failures) console.log(`  ${red('·')} ${f}`)
  process.exit(1)
}

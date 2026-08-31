#!/usr/bin/env node
/**
 * Option A — per-account ranking.
 *
 * Clarify the criteria against the whole corpus first. If two answers cannot both
 * govern the same site, ask that collision before ranking — do not rewrite it away.
 * Then fold the settled answers into one statement and rank each account's sites
 * in their own call. Splitting by account costs no extra tokens (the account block
 * is sent once with the sites it belongs to) and keeps every within-account
 * comparison inside a single judgement.
 *
 *   node experiment/run.js "80% case pick from ground level"
 *   node experiment/run.js "..." --auto            # take option 1 throughout
 *   node experiment/run.js "..." --answers 2,1,3,2 # answer by option number
 *   node experiment/run.js "..." --answers '1|ft:site-level only|3' --tag freetext
 *   node experiment/run.js "..." --questions-file experiment/.cache/questions/100k-sqft-dc.json --strict-presets
 *
 * By default questions are recomputed every run. Pass --questions-file to reuse a frozen set.
 */
import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import { readQuestionSnapshot } from '../code/questions-io.js'
import { loadAccounts, corpusTokens } from '../code/corpus.js'
import { findAmbiguity, findAnswerConflicts, settleConflict } from '../code/ambiguity.js'
import { synthesizeCriteria } from '../code/synthesize.js'
import { rankByAccount } from '../code/rank.js'
import { buildReport, writeReport } from '../code/report.js'
import { REASONING_EFFORT, resetUsage, usage } from '../code/openai.js'
import { BAND_COLOR, bold, cyan, dim, green, heading, red, table, yellow } from '../code/render.js'

/** Runaway guard only — the loop exits when the conflict check comes back clean. */
const MAX_CONFLICT_ROUNDS = 6

function parseArgs(argv) {
  const args = {
    criteria: '',
    auto: false,
    answers: null,
    refresh: false,
    tag: '',
    questionsFile: '',
    strictPresets: false,
  }
  const rest = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--auto') args.auto = true
    else if (arg === '--refresh') args.refresh = true
    else if (arg === '--strict-presets') args.strictPresets = true
    else if (arg === '--questions-file') args.questionsFile = String(argv[++i] || '')
    else if (arg === '--tag') args.tag = String(argv[++i] || '')
    else if (arg === '--answers') {
      const raw = String(argv[++i] || '')
      // Prefer | so free-text answers can contain commas: --answers '1|ft:site-only, no account|3'
      args.answers = raw.includes('|')
        ? raw.split('|').map((s) => s.trim())
        : raw.split(',').map((s) => s.trim())
    }
    // An unrecognised --flag would otherwise be swept into the criteria text and ranked,
    // which costs a full run to discover. --recompute used to be real; say so plainly.
    else if (arg.startsWith('--')) {
      const hint = arg === '--recompute' ? ' Questions are always recomputed now, so it is no longer needed.' : ''
      throw new Error(`Unknown option ${arg}.${hint}`)
    }
    else rest.push(arg)
  }
  args.criteria = rest.join(' ').trim()
  return args
}

/**
 * readline/promises leaves a pending question unresolved when stdin closes, and the
 * process then exits silently mid-run. Resolve to "" on close instead.
 */
function ask(rl, prompt) {
  return new Promise((resolve) => {
    let done = false
    const finish = (value) => {
      if (done) return
      done = true
      rl.off('close', onClose)
      resolve(value)
    }
    const onClose = () => finish('')
    rl.once('close', onClose)
    rl.question(prompt).then(finish, () => finish(''))
  })
}

/**
 * Preset tokens:
 *   "1" / "2" …     pick that option number
 *   "ft:…" / "text:…"  choose the free-text option and use the typed text
 */
function parsePresetToken(token) {
  const raw = String(token || '').trim()
  if (!raw) return null
  const free = raw.match(/^(?:ft|text|free):\s*(.+)$/i)
  if (free) return { freeText: free[1].trim() }
  const n = Number(raw)
  if (Number.isInteger(n) && n > 0) return { index: n - 1 }
  return { freeText: raw }
}

async function askQuestions(questions, { auto, preset, rl, offset = 0, strictPresets = false }) {
  const answers = []

  for (const [index, question] of questions.entries()) {
    console.log(`\n${bold(`Q${offset + index + 1}. ${question.question}`)}`)
    if (question.grounding) console.log(dim(`    from the reports: ${question.grounding}`))
    if (question.sitesThatMove) console.log(dim(`    sites that move: ${question.sitesThatMove}`))
    question.options.forEach((option, i) => console.log(`    ${cyan(String(i + 1))}. ${option.label}`))

    const freeTextIndex = question.options.findIndex((o) => o.freeText)
    const presetToken = parsePresetToken(preset?.[offset + index])

    let picked
    let freeTextOverride = ''

    if (presetToken?.freeText) {
      picked = freeTextIndex >= 0 ? freeTextIndex : 0
      freeTextOverride = presetToken.freeText
      console.log(dim(`    > free text (preset): ${freeTextOverride}`))
    } else if (presetToken && presetToken.index != null) {
      picked = presetToken.index
      console.log(dim(`    > ${presetToken.index + 1} (preset)`))
    } else if (strictPresets) {
      throw new Error(
        `Preset answer missing for Q${offset + index + 1} (${question.question.slice(0, 60)}…). ` +
          'Add another token to --answers or drop --strict-presets.',
      )
    } else if (auto || !rl) {
      picked = 0
      console.log(dim('    > 1 (auto)'))
    } else {
      const typed = (await ask(rl, `    ${bold('>')} `)).trim()
      picked = typed === '' ? 0 : Number(typed) - 1
    }

    const option = question.options[picked] || question.options[0]
    let text = option.label
    if (option.freeText) {
      if (freeTextOverride) {
        text = freeTextOverride
      } else {
        text = rl ? (await ask(rl, `    ${bold('your answer:')} `)).trim() : ''
        if (!text) {
          console.log(dim('    nothing entered - taking option 1'))
          text = question.options[0].label
        }
      }
    }
    answers.push({ id: question.id, question: question.question, answer: text })
  }

  return answers
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.criteria) {
    console.error('Usage: node experiment/test/run.js "<criteria>" [--auto] [--answers 1,2]')
    process.exit(1)
  }

  resetUsage()
  console.log(heading('Criteria'))
  console.log(`  ${args.criteria}`)

  process.stdout.write(dim('\n  loading research... '))
  const data = await loadAccounts({ refresh: args.refresh })
  console.log(dim(`${data.sites.length} sites across ${data.accounts.length} accounts (${corpusTokens(data).toLocaleString()} tokens)`))

  let ambiguity
  if (args.questionsFile) {
    const frozen = readQuestionSnapshot(args.criteria)
    ambiguity = {
      ambiguous: frozen.ambiguous,
      reading: frozen.reading,
      considered: frozen.considered,
      questions: frozen.questions,
    }
    console.log(
      dim(
        `  using frozen questions (${frozen.questions.length} saved, ${frozen.savedAt || 'no date'})`,
      ),
    )
  } else {
    process.stdout.write(dim('  checking for ambiguity... '))
    ambiguity = await findAmbiguity(args.criteria, data)
    console.log(dim(ambiguity.ambiguous ? `${ambiguity.questions.length} question(s)` : 'none found'))
  }

  const rl =
    args.auto || args.answers || args.strictPresets ? null : createInterface({ input: stdin, output: stdout })
  let answers = []
  let rounds = 0
  // Questions put to the user, including settlements. Not the same as answers.length:
  // a settlement replaces the answers it resolves, so the surviving count under-reports
  // how much was actually asked.
  let questionsAsked = 0
  try {
    if (ambiguity.ambiguous) {
      console.log(heading('Clarifying questions'))
      console.log(dim('  Pick a number, or press Enter for option 1.'))
      answers = await askQuestions(ambiguity.questions, {
        auto: args.auto,
        preset: args.answers,
        rl,
        strictPresets: args.strictPresets,
      })
      questionsAsked += ambiguity.questions.length
    } else {
      console.log(heading('No clarifying questions'))
      console.log(`  ${ambiguity.reading || 'The criteria has one sensible operational reading.'}`)
      for (const item of ambiguity.considered) console.log(dim(`  considered: ${item}`))
    }

    // Answers can still collide even when the first pass tried to keep them coherent.
    // Ask that here, then *replace* the colliding answers — do not stack a third rule
    // on top of both. Ranking never sees two rules that cannot both hold, so this keeps
    // asking until the check comes back clean. MAX_CONFLICT_ROUNDS is a runaway guard,
    // not a budget: reaching it means the collision is not converging, and the run stops
    // rather than ranking under two rules that contradict each other.
    while (answers.length) {
      rounds += 1
      if (rounds > MAX_CONFLICT_ROUNDS) {
        throw new Error(
          `Answers still conflict after ${MAX_CONFLICT_ROUNDS} rounds. Nothing was ranked — ` +
            'rerun and pick options that settle the collision outright.',
        )
      }
      process.stdout.write(dim('\n  checking answers for conflicts... '))
      const check = await findAnswerConflicts(args.criteria, answers)
      if (check.failed) {
        throw new Error(
          'The conflict check could not run, so the answers cannot be confirmed compatible. ' +
            'Nothing was ranked — rerun once the API is reachable.',
        )
      }
      if (!check.conflict) {
        console.log(dim('none'))
        break
      }
      console.log(dim('found'))
      console.log(heading('These answers pull against each other'))
      if (check.why) console.log(`  ${check.why}`)
      console.log(
        dim(
          `  Replacing answers ${check.collidingIndexes.map((i) => i + 1).join(' & ')} with your pick. ` +
            'Nothing is ranked until this is settled.',
        ),
      )
      const extra = await askQuestions(check.questions, {
        auto: args.auto,
        preset: args.answers,
        rl,
        strictPresets: args.strictPresets,
        // Tokens consumed so far, not answers surviving: a settlement shrinks the answer
        // list, so answers.length walks backwards and re-reads a spent preset token.
        offset: questionsAsked,
      })
      questionsAsked += check.questions.length
      answers = settleConflict(answers, extra, check.collidingIndexes)
      console.log(dim(`  settled — ${answers.length} answer(s) remain for synthesis`))
    }
  } finally {
    rl?.close()
  }

  process.stdout.write(dim('\n  folding your answers into the criteria... '))
  const synthesis = await synthesizeCriteria(args.criteria, answers)
  console.log(dim('done'))
  console.log(`\n  ${bold('Resolved criteria')}`)
  console.log(`  ${cyan(synthesis.resolved)}`)
  for (const item of synthesis.assumptions) console.log(dim(`  assumed  ${item}`))

  console.log(heading('Ranking, one call per account'))
  const started = Date.now()
  const ranking = await rankByAccount({
    resolved: synthesis.resolved,
    data,
    onProgress: ({ done, total, account, sites }) =>
      console.log(`  ${cyan(`${done}/${total}`)}  ${account} ${dim(`(${sites} sites)`)}`),
  })
  const seconds = ((Date.now() - started) / 1000).toFixed(0)

  const results = ranking.results
  const shown = results.filter((r) => r.confidence === 'High' || r.confidence === 'Medium')
  console.log()
  if (shown.length) {
    console.log(
      table(shown.slice(0, 25), [
        { header: 'SCORE', align: 'right', render: (r) => BAND_COLOR[r.confidence](r.score?.toFixed(2) ?? '—') },
        { header: 'FIT', render: (r) => BAND_COLOR[r.confidence](r.confidence) },
        { header: 'ACCOUNT', width: 20, render: (r) => r.accountName || '-' },
        { header: 'SITE', width: 34, render: (r) => r.address || r.siteId },
        { header: 'EVIDENCE', width: 66, render: (r) => r.evidence },
      ]),
    )
  } else {
    console.log(dim('  No site reached Medium or above.'))
  }

  if (ranking.missing) {
    console.log(`\n  ${yellow(`${ranking.missing} site(s) returned no verdict — reported separately, not counted as Low.`)}`)
  }
  if (usage.truncated) {
    console.log(`  ${yellow(`${usage.truncated} response(s) hit a length limit — output may be incomplete.`)}`)
  }

  const stats = {
    'Sites assessed': results.length,
    'Accounts': data.accounts.length,
    'Clarifying questions': questionsAsked,
    'Answers after settlement': answers.length,
    'Conflict rounds': rounds,
    'Unranked sites': ranking.missing,
    'LLM calls': usage.calls,
    'Input tokens': usage.promptTokens.toLocaleString(),
    'Cached input tokens': usage.cachedTokens.toLocaleString(),
    'Output tokens': usage.completionTokens.toLocaleString(),
    'Reasoning tokens': usage.reasoningTokens.toLocaleString(),
    'Reasoning effort': REASONING_EFFORT || 'default (medium)',
    'Ranking time': `${seconds}s`,
  }

  const path = writeReport(
    buildReport({ criteria: args.criteria, ambiguity, answers, synthesis, ranking, stats }),
    args.criteria,
    { tag: args.tag },
  )
  console.log(`\n  ${green('written')} ${path.replace(process.cwd() + '/', '')}`)
}

main().catch((err) => {
  console.error(`\n${red('Failed:')} ${err.message}`)
  process.exit(1)
})

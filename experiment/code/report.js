import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { OUTPUT_DIR } from './env.js'
import { renderClarifications } from './ambiguity.js'

/**
 * The run, written as a readable transcript: the request, the questions
 * and answers, the criteria that was actually ranked, then every site.
 *
 * High and Medium get a full section. Low sites are listed compactly — at 61 sites a
 * full section each would bury the result.
 */

export function criteriaSlug(text) {
  return String(text || 'criteria')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48) || 'criteria'
}

function siteSection(row, index) {
  return [
    `### ${index}. ${row.address || row.siteId} — ${row.accountName}`,
    '',
    `**Score:** ${row.score?.toFixed(2) ?? '—'}  (${row.confidence})`,
    '',
    `**Evidence:** ${row.evidence || '(none given)'}`,
  ].join('\n')
}

function rankingLine(results) {
  const counts = { High: 0, Medium: 0, Low: 0, Unranked: 0 }
  for (const row of results) counts[row.confidence] = (counts[row.confidence] || 0) + 1
  const ranked = counts.High + counts.Medium + counts.Low
  const tail = counts.Unranked ? ` ${counts.Unranked} site(s) returned no verdict and are NOT counted.` : ''
  return `${counts.High} High → ${counts.Medium} Medium → ${counts.Low} Low, across ${ranked} ranked sites.${tail}`
}

export function buildReport({ criteria, ambiguity, answers, synthesis, ranking, stats }) {
  const { results } = ranking
  const matched = results.filter((r) => r.confidence === 'High' || r.confidence === 'Medium')
  const low = results.filter((r) => r.confidence === 'Low')
  const notRanked = results.filter((r) => r.confidence === 'Unranked')

  const parts = ['## The criteria you asked for', '', `> ${String(criteria || '').trim()}`, '', '---', '']

  if (answers?.length) {
    parts.push(renderClarifications(answers), '')
  } else {
    parts.push(
      `No clarifying questions were needed.${ambiguity?.reading ? ` ${ambiguity.reading}` : ''}`,
      '',
    )
    for (const item of ambiguity?.considered || []) parts.push(`- *Considered and rejected:* ${item}`)
    if ((ambiguity?.considered || []).length) parts.push('')
  }

  if (synthesis?.resolved && synthesis.resolved !== criteria) {
    parts.push('---', '', '## The criteria that was ranked', '', `> ${synthesis.resolved}`, '')
    for (const item of synthesis.assumptions || []) parts.push(`- **Assumed:** ${item}`)
    if ((synthesis.assumptions || []).length) parts.push('')
  }

  parts.push('---', '', '## Ranking', '', rankingLine(results), '')

  if (matched.length) {
    parts.push('## Sites matching the criteria', '')
    matched.forEach((row, i) => parts.push(siteSection(row, i + 1), ''))
  } else {
    parts.push('No site reached Medium or above on this criteria.', '')
  }

  if (low.length) {
    parts.push(`## Low — ${low.length} sites`, '')
    for (const row of low) {
      parts.push(`- **${row.address || row.siteId}** — ${row.score?.toFixed(2) ?? '—'} (${row.accountName}) — ${row.evidence || 'no evidence given'}`)
    }
    parts.push('')
  }

  if (notRanked.length) {
    parts.push(`## Not ranked — ${notRanked.length} sites`, '')
    parts.push('These returned no verdict. They are **not** Low; they were not assessed.', '')
    for (const row of notRanked) parts.push(`- **${row.address || row.siteId}** (${row.accountName})`)
    parts.push('')
  }

  parts.push('---', '', '## Run', '')
  for (const [label, value] of Object.entries(stats || {})) parts.push(`- ${label}: ${value}`)

  return parts.join('\n')
}

export function writeReport(report, criteria, { tag = '' } = {}) {
  const folder = resolve(OUTPUT_DIR, criteriaSlug(criteria))
  if (!existsSync(folder)) mkdirSync(folder, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const suffix = tag ? `--${criteriaSlug(tag)}` : ''
  const path = resolve(folder, `${stamp}${suffix}.md`)
  writeFileSync(path, report)
  return path
}

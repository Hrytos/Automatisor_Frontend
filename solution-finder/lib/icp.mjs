/**
 * Step 4 — solution profile → ICP segment recommendations.
 *
 * No web search. Reads 03-fit.json and derives rankable criteria strings
 * for the ABM Discover ICP pipeline.
 */

import { resolve } from 'node:path'
import { hostOf } from './http.mjs'
import { MODEL, cleanOfferingText, completeJson, fillPrompt, readPrompt } from './agent.mjs'
import { loadJson } from './catalogue.mjs'
import { withSpan } from './observability.mjs'

const AXES = new Set(['operation', 'scale', 'trigger', 'vertical', 'workflow'])
export const MAX_ICP_SEGMENTS = 4

export const ICP_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['note', 'name', 'segments'],
  properties: {
    note: { type: 'string' },
    name: { type: 'string' },
    segments: {
      type: 'array',
      maxItems: MAX_ICP_SEGMENTS,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['rank', 'name', 'axis', 'criteria', 'why'],
        properties: {
          rank: { type: 'integer' },
          name: { type: 'string' },
          axis: { type: 'string', enum: ['operation', 'scale', 'trigger', 'vertical', 'workflow'] },
          criteria: { type: 'string' },
          why: { type: 'string' },
        },
      },
    },
  },
}

export function step4Path(outputDir, domain) {
  return resolve(outputDir, hostOf(domain), '04-icp.json')
}

export function loadStep4(outputDir, domain) {
  return loadJson(step4Path(outputDir, domain))
}

function cleanText(value) {
  return cleanOfferingText(value).replace(/\s+/g, ' ').trim()
}

function asBlock(text, fallback = '(none)') {
  const value = String(text || '').trim()
  return value || fallback
}

function normalizeSegments(rows) {
  const normalized = (rows || [])
    .map((row, index) => ({
      rank: Number.isInteger(row.rank) && row.rank > 0 ? row.rank : index + 1,
      name: cleanText(row.name),
      axis: AXES.has(row.axis) ? row.axis : 'operation',
      criteria: cleanText(row.criteria),
      why: cleanText(row.why),
    }))
    .filter((row) => row.name && row.criteria)
    .sort((a, b) => a.rank - b.rank)

  return normalized.slice(0, MAX_ICP_SEGMENTS).map((row, index) => ({ ...row, rank: index + 1 }))
}

function axisCounts(segments) {
  const counts = {}
  for (const row of segments) counts[row.axis] = (counts[row.axis] || 0) + 1
  return counts
}

export function renderIcpMarkdown(result) {
  const lines = [`# ${result.name || 'Offering'} — ICP recommendations`, '']
  if (result.description) {
    lines.push('## Solution', '', result.description, '')
  }
  lines.push('## Segments (rank 1 = hunt first)', '')
  for (const row of result.segments || []) {
    lines.push(`### ${row.rank}. ${row.name} _(${row.axis})_`, '', row.criteria, '')
    if (row.why) lines.push(`_${row.why}_`, '')
  }
  if (!(result.segments || []).length) lines.push('_none_', '')
  lines.push('')
  return `${lines.join('\n')}\n`
}

export async function recommendIcpSegments(fitProfile, { onProgress = () => {} } = {}) {
  const host = hostOf(fitProfile.domain)
  const startedAt = Date.now()
  const report = (phase, detail) => onProgress({ domain: host, phase, detail })

  report('researching', `ICP segments for ${fitProfile.name || 'offering'}`)

  const prompt = fillPrompt(readPrompt('icp-recommendations.md'), {
    VENDOR_NAME: fitProfile.vendor || host,
    VENDOR_DOMAIN: host,
    OFFERING_NAME: fitProfile.name || '',
    OFFERING_DESCRIPTION: asBlock(fitProfile.description),
    GOOD_FIT: asBlock(fitProfile.goodFitText),
    BAD_FIT: asBlock(fitProfile.badFitText),
    PROOF_POINTS: proofBlock(fitProfile),
  })

  const { data, usage } = await withSpan(
    'icp recommend {name}',
    { domain: host, offering: fitProfile.name || '' },
    () => completeJson(prompt, { schema: ICP_SCHEMA }),
  )

  const name = cleanText(data?.name) || fitProfile.name || ''
  const segments = normalizeSegments(data?.segments)
  const warnings = []
  const axes = axisCounts(segments)
  const duplicateAxes = Object.entries(axes).filter(([, count]) => count > 1).map(([axis]) => axis)
  if (duplicateAxes.length) {
    warnings.push(`multiple segments share axis: ${duplicateAxes.join(', ')}`)
  }

  return {
    domain: host,
    vendor: fitProfile.vendor || '',
    mode: 'agent',
    step: 4,
    name,
    description: String(fitProfile.description || '').trim(),
    source_url: fitProfile.source_url || '',
    goodFitText: fitProfile.goodFitText || '',
    badFitText: fitProfile.badFitText || '',
    segments,
    stats: {
      segments: segments.length,
      axes,
    },
    error: segments.length ? null : cleanOfferingText(data?.note) || 'No ICP segments returned',
    note: cleanOfferingText(data?.note),
    warnings,
    elapsedMs: Date.now() - startedAt,
    usage,
    model: MODEL,
  }
}

function proofBlock(fitProfile) {
  const points = fitProfile.proof_points || []
  if (!points.length) {
    const fromStep1 = fitProfile.proofPoints
    if (Array.isArray(fromStep1) && fromStep1.length) {
      return fromStep1
        .map((point) => {
          const customer = String(point.customer || '').trim() || 'Unknown customer'
          const result = String(point.result || '').trim() || 'no result recorded'
          return `- ${customer}: ${result}`
        })
        .join('\n')
    }
    return '(none)'
  }
  return points
    .map((point) => {
      const customer = String(point.customer || '').trim() || 'Unknown customer'
      const result = String(point.result || '').trim() || 'no result recorded'
      return `- ${customer}: ${result}`
    })
    .join('\n')
}

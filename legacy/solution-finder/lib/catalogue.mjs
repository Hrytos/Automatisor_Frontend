/**
 * Shared access to step-1 output. Step 2 is parked — the chosen offering's
 * own card (name, description, citations) is what later steps read.
 */

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { hostOf } from './http.mjs'

export function step1Path(outputDir, domain) {
  return resolve(outputDir, hostOf(domain), '01-offerings.json')
}

export function loadJson(path) {
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

export function loadStep1(outputDir, domain) {
  return loadJson(step1Path(outputDir, domain))
}

export function findOffering(offerings, name) {
  const wanted = String(name || '').trim().toLowerCase()
  const list = offerings || []
  if (!wanted || !list.length) return { offering: null, matches: [] }

  const exact = list.find((row) => String(row.name || '').trim().toLowerCase() === wanted)
  if (exact) return { offering: exact, matches: [exact] }

  const matches = list.filter((row) => {
    const have = String(row.name || '').trim().toLowerCase()
    return have.includes(wanted) || wanted.includes(have)
  })
  return { offering: matches.length === 1 ? matches[0] : null, matches }
}

export function citationLines(citations) {
  const urls = (citations || [])
    .map((row) => (typeof row === 'string' ? row : row?.url))
    .map((url) => String(url || '').trim())
    .filter(Boolean)
  return urls.length ? urls.map((url) => `- ${url}`).join('\n') : '(none)'
}

export function proofLines(points) {
  if (!points?.length) return '(none)'
  return points
    .map((point) => {
      const customer = String(point.customer || '').trim() || 'Unknown customer'
      const result = String(point.result || '').trim() || 'no result recorded'
      const url = String(point.url || '').trim()
      return `- ${customer}: ${result}${url ? ` (${url})` : ''}`
    })
    .join('\n')
}

export function siblingLines(siblings, chosenName) {
  const chosen = String(chosenName || '').trim().toLowerCase()
  const names = [...new Set((siblings || []).map((name) => String(name || '').trim()).filter(Boolean))].filter(
    (name) => name.toLowerCase() !== chosen,
  )
  return names.length ? names.map((name) => `- ${name}`).join('\n') : '(none)'
}

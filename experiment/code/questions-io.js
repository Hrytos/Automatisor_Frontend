import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { criteriaSlug } from './report.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const QUESTIONS_DIR = resolve(ROOT, '.cache/questions')

export function questionSnapshotPath(criteria) {
  return resolve(QUESTIONS_DIR, `${criteriaSlug(criteria)}.json`)
}

export function readQuestionSnapshot(criteriaOrPath) {
  const path =
    String(criteriaOrPath).includes('/') || String(criteriaOrPath).endsWith('.json')
      ? resolve(criteriaOrPath)
      : questionSnapshotPath(criteriaOrPath)
  if (!existsSync(path)) {
    throw new Error(`No frozen questions at ${path} — run node experiment/snapshot-questions.js first`)
  }
  const raw = JSON.parse(readFileSync(path, 'utf8'))
  return {
    path,
    criteria: String(raw.criteria || criteriaOrPath),
    savedAt: raw.savedAt || '',
    siteCount: Number(raw.siteCount) || 0,
    ambiguous: raw.ambiguous === true,
    reading: String(raw.reading || '').trim(),
    considered: (Array.isArray(raw.considered) ? raw.considered : []).map((c) => String(c).trim()).filter(Boolean),
    questions: Array.isArray(raw.questions) ? raw.questions : [],
  }
}

export function writeQuestionSnapshot(criteria, ambiguity, siteCount) {
  if (!existsSync(QUESTIONS_DIR)) mkdirSync(QUESTIONS_DIR, { recursive: true })
  const path = questionSnapshotPath(criteria)
  const payload = {
    criteria: String(criteria || '').trim(),
    savedAt: new Date().toISOString(),
    siteCount: Number(siteCount) || 0,
    ambiguous: ambiguity.ambiguous === true,
    reading: ambiguity.reading || '',
    considered: ambiguity.considered || [],
    questions: ambiguity.questions || [],
  }
  writeFileSync(path, JSON.stringify(payload, null, 2))
  return path
}

export function snapshotExists(criteria) {
  return existsSync(questionSnapshotPath(criteria))
}

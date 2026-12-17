/** Small shared helpers: dates, text similarity, concurrency, disk cache. */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..') // newsfeed-main-prod
const CACHE_DIR = resolve(ROOT, 'cache')

export const isoDay = (date) => date.toISOString().slice(0, 10)

export function addDays(day, count) {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + count)
  return isoDay(date)
}

export const hash = (value) => createHash('sha1').update(String(value)).digest('hex').slice(0, 16)

export function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

const STOP_WORDS = new Set(
  'a an and are as at by for from in into is its of on or that the to with new will after over'.split(' '),
)

function titleTokens(title) {
  return new Set(
    String(title)
      .toLowerCase()
      .replace(/[^a-z0-9$ ]+/g, ' ')
      .split(/\s+/)
      .filter((word) => word.length > 1 && !STOP_WORDS.has(word)),
  )
}

/** Share of words two titles have in common (0 to 1). */
export function titleSimilarity(a, b) {
  const left = titleTokens(a)
  const right = titleTokens(b)
  if (!left.size || !right.size) return 0
  let shared = 0
  for (const word of left) if (right.has(word)) shared += 1
  return shared / (left.size + right.size - shared)
}

/** Run `worker` over `items`, at most `limit` at a time. A failed item becomes null. */
export async function mapLimit(items, limit, worker) {
  const results = new Array(items.length)
  let next = 0
  async function run() {
    while (next < items.length) {
      const index = next
      next += 1
      try {
        results[index] = await worker(items[index], index)
      } catch (error) {
        console.error(`  item ${index} failed: ${error.message}`)
        results[index] = null
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run))
  return results
}

export function readCache(key, maxAgeMs = Infinity) {
  try {
    const entry = JSON.parse(readFileSync(resolve(CACHE_DIR, `${key}.json`), 'utf8'))
    if (Date.now() - entry.savedAt > maxAgeMs) return null
    return entry.value
  } catch {
    return null
  }
}

export function writeCache(key, value) {
  mkdirSync(CACHE_DIR, { recursive: true })
  writeFileSync(resolve(CACHE_DIR, `${key}.json`), JSON.stringify({ savedAt: Date.now(), value }))
}

export function fillTemplate(template, values) {
  return template.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values[name] ?? ''))
}

export function loadPrompt(name) {
  return readFileSync(resolve(ROOT, 'prompts', `${name}.md`), 'utf8')
}

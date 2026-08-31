import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

/** experiment/code -> repo root */
export const REPO_ROOT = resolve(HERE, '../..')
export const ROOT = resolve(HERE, '..')
export const CACHE_DIR = resolve(ROOT, '.cache')
export const OUTPUT_DIR = resolve(ROOT, 'output')
export const PROMPT_DIR = resolve(ROOT, 'prompts')

/** Load .env then .env.local (later wins) from the repo root. */
export function loadEnv() {
  for (const name of ['.env', '.env.local']) {
    const path = resolve(REPO_ROOT, name)
    if (!existsSync(path)) continue
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
      if (!line || line.trim().startsWith('#')) continue
      const m = line.match(/^([^#=]+)=(.*)$/)
      if (m) process.env[m[1].trim()] = m[2].trim()
    }
  }
}

export function requireEnv(name) {
  const value = String(process.env[name] || '').trim()
  if (!value) throw new Error(`Missing ${name} in .env / .env.local`)
  return value
}

export function readPrompt(name) {
  return readFileSync(resolve(PROMPT_DIR, name), 'utf8')
}

/**
 * Load .env.local / .env into process.env.
 *
 * Looks in discovery/ first, then the repo root, so the existing root keys
 * (VITE_OPENAI_API_KEY, VITE_GOOGLE_MAPS_API_KEY) are picked up automatically.
 * Real environment variables always win over the files.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export function loadEnvLocal(cwd = process.cwd()) {
  for (const root of [cwd, resolve(cwd, '..')]) {
    for (const name of ['.env.local', '.env']) {
      try {
        const text = readFileSync(resolve(root, name), 'utf8')
        for (const line of text.split(/\r?\n/)) {
          if (!line || line.trim().startsWith('#')) continue
          const match = line.match(/^([^#=]+)=(.*)$/)
          if (match && !process.env[match[1].trim()]) {
            process.env[match[1].trim()] = match[2].trim()
          }
        }
      } catch {
        /* file is optional */
      }
    }
  }
}

export function openAiKey() {
  return process.env.OPENAI_API_KEY || process.env.VITE_OPENAI_API_KEY || ''
}

export function googleMapsKey() {
  return process.env.GOOGLE_MAPS_API_KEY || process.env.VITE_GOOGLE_MAPS_API_KEY || ''
}

/**
 * Load .env.local / .env into process.env for the prototype scripts.
 *
 * Shared by both the agent and the crawler; existing values win, so a real
 * environment variable always beats the file.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export function loadEnvLocal(cwd = process.cwd()) {
  const roots = [cwd, resolve(cwd, '..')]
  for (const root of roots) {
  for (const name of ['.env.local', '.env']) {
    try {
      const text = readFileSync(resolve(root, name), 'utf8')
      for (const line of text.split(/\r?\n/)) {
        if (!line || line.trim().startsWith('#')) continue
        const match = line.match(/^([^#=]+)=(.*)$/)
        if (match && !process.env[match[1].trim()]) process.env[match[1].trim()] = match[2].trim()
      }
    } catch {
      /* file is optional */
    }
  }
  }
}

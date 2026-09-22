/**
 * Prompt templates, read from discovery/prompts/*.md.
 *
 * The main app keeps its prompts as .md next to the code and pulls them in with
 * Vite's `?raw`. Node has no `?raw`, so this reads the same files off disk and
 * caches them. When discovery moves into the app, the .md files move as-is and
 * only this loader is dropped.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PROMPT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'prompts')
const cache = new Map()

export function loadPrompt(name) {
  if (!cache.has(name)) {
    cache.set(name, readFileSync(resolve(PROMPT_DIR, `${name}.md`), 'utf8'))
  }
  return cache.get(name)
}

/** Fill every {{TOKEN}} in a template. Missing keys are left alone, not blanked. */
export function fillPrompt(template, values) {
  let out = template
  for (const [token, value] of Object.entries(values || {})) {
    out = out.replaceAll(`{{${token}}}`, String(value ?? ''))
  }
  return out
}

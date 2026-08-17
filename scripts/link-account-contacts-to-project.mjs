/**
 * @deprecated Use scripts/sync-team-people-contacts.mjs (all projects on the team, no hardcoded IDs).
 *
 * Usage:
 *   node scripts/link-account-contacts-to-project.mjs
 *   node scripts/link-account-contacts-to-project.mjs --team-id <uuid>
 */
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

console.warn('link-account-contacts-to-project.mjs is deprecated — running sync-team-people-contacts.mjs\n')

const script = resolve(process.cwd(), 'scripts/sync-team-people-contacts.mjs')
const result = spawnSync(process.execPath, [script, ...process.argv.slice(2)], { stdio: 'inherit' })
process.exit(result.status ?? 1)

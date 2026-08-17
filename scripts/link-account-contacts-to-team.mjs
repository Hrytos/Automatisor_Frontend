/**
 * @deprecated Use scripts/sync-team-people-contacts.mjs (team-wide, no hardcoded IDs).
 *
 * Usage:
 *   node scripts/link-account-contacts-to-team.mjs
 *   node scripts/link-account-contacts-to-team.mjs --team-id <uuid>
 */
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

console.warn('link-account-contacts-to-team.mjs is deprecated — running sync-team-people-contacts.mjs\n')

const script = resolve(process.cwd(), 'scripts/sync-team-people-contacts.mjs')
const result = spawnSync(process.execPath, [script, ...process.argv.slice(2)], { stdio: 'inherit' })
process.exit(result.status ?? 1)

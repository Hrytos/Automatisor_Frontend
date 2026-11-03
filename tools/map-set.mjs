#!/usr/bin/env node
/**
 * Update docs/migration/feature-map.json from stdin, one entry per line:
 *   <src file>#<export> backend <py ref> [fe ref]
 *   <src file>#<export> frontend <fe ref>
 *   <src file>#<export> removed <reason...>
 * "fe ref" may be "=" for "same export in the moved frontend file".
 */
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const MAP = path.join(ROOT, 'docs/migration/feature-map.json')
const map = JSON.parse(fs.readFileSync(MAP, 'utf8'))
const lines = fs.readFileSync(0, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//'))
const same = (key) => {
  const [file, name] = key.split('#')
  return `frontend/${file}:${name}`
}
let n = 0
for (const line of lines) {
  const [key, status, ...rest] = line.split(/\s+/)
  if (!map[key]) {
    console.error(`unknown key ${key}`)
    process.exitCode = 1
    continue
  }
  if (status === 'backend') {
    const entry = { status, py: rest[0] }
    if (rest[1]) entry.fe = rest[1] === '=' ? same(key) : rest[1]
    map[key] = entry
  } else if (status === 'frontend') {
    map[key] = { status, fe: !rest[0] || rest[0] === '=' ? same(key) : rest[0] }
  } else if (status === 'removed') {
    map[key] = { status, why: rest.join(' ') }
  } else {
    console.error(`bad status in: ${line}`)
    process.exitCode = 1
    continue
  }
  n += 1
}
fs.writeFileSync(MAP, JSON.stringify(map, null, 1) + '\n')
console.log(`updated ${n}`)

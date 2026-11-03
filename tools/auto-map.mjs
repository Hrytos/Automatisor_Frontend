#!/usr/bin/env node
/**
 * For every todo export of a source file, map it to the Python function with the same
 * snake_case name in the given module(s) when one exists; otherwise to the frontend file.
 *   node tools/auto-map.mjs <src file> <py module> [<py module> ...] [--overrides name=py_func,...]
 */
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const MAP = path.join(ROOT, 'docs/migration/feature-map.json')
const args = process.argv.slice(2)
const ovIdx = args.indexOf('--overrides')
const overrides = {}
if (ovIdx >= 0) {
  for (const pair of (args[ovIdx + 1] || '').split(',').filter(Boolean)) {
    const [k, v] = pair.split('=')
    overrides[k] = v
  }
  args.splice(ovIdx, 2)
}
const [src, ...pyMods] = args
const map = JSON.parse(fs.readFileSync(MAP, 'utf8'))
const snake = (s) =>
  s
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase()
const pyText = pyMods.map((m) => [m, fs.readFileSync(path.join(ROOT, m), 'utf8')])
const feFile = `frontend/${src}`
const feText = fs.existsSync(path.join(ROOT, feFile)) ? fs.readFileSync(path.join(ROOT, feFile), 'utf8') : ''
let n = 0
for (const key of Object.keys(map)) {
  if (!key.startsWith(`${src}#`) || map[key].status !== 'todo') continue
  const name = key.split('#')[1]
  const candidates = [overrides[name], snake(name), name.toUpperCase() === name ? name : null].filter(Boolean)
  let hit = null
  for (const cand of candidates) {
    for (const [mod, text] of pyText) {
      const re = new RegExp(`^(?:async\\s+)?def\\s+${cand}\\s*\\(|^${cand}\\s*[:=]`, 'm')
      if (re.test(text)) {
        hit = `${mod}:${cand}`
        break
      }
    }
    if (hit) break
  }
  const feHas = new RegExp(`^export\\s+(?:async\\s+)?(?:function\\*?|const|let|class)\\s+${name}\\b|^export\\s*\\{[^}]*\\b${name}\\b[^}]*\\}`, 'm').test(feText)
  if (hit) map[key] = feHas ? { status: 'backend', py: hit, fe: `${feFile}:${name}` } : { status: 'backend', py: hit }
  else if (feHas) map[key] = { status: 'frontend', fe: `${feFile}:${name}` }
  else continue
  n += 1
}
fs.writeFileSync(MAP, JSON.stringify(map, null, 1) + '\n')
console.log(`${src}: mapped ${n}`)

#!/usr/bin/env node
/**
 * Checks that every exported function in the pre-migration code has a home.
 *
 * Source of truth for "what existed": git commit BASE (before the move), files under
 * src/{api,services,lib,plans,utils,constants}, supabase/functions/*, lambda/*.
 * Where each one went: docs/migration/feature-map.json.
 *
 * Each export maps to one of:
 *   { "status": "backend",  "py": "backend/app/x.py:func", "fe"?: "frontend/src/x.js:name" }
 *   { "status": "frontend", "fe": "frontend/src/x.js:name" }   pure UI / browser helper
 *   { "status": "removed",  "why": "..." }
 *
 * Usage: node tools/migration-check.mjs [--init] [--todo]
 *   --init  add missing exports to the map as "todo"
 *   --todo  print the todo list
 */
import { execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const BASE = 'afde8dd'
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const MAP = path.join(ROOT, 'docs/migration/feature-map.json')
const args = new Set(process.argv.slice(2))

const git = (cmd) => execSync(`git ${cmd}`, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 })

const files = git(`ls-tree -r --name-only ${BASE}`)
  .split('\n')
  .filter(
    (f) =>
      (/^src\/(api|services|lib|plans|utils|constants)\//.test(f) && /\.(js|jsx)$/.test(f)) ||
      /^src\/[A-Za-z]+\.js$/.test(f) ||
      (/^supabase\/functions\/[^/]+\/index\.ts$/.test(f)) ||
      (/^supabase\/functions\/_shared\/.*\.ts$/.test(f)) ||
      /^lambda\/[^/]+\/index\.js$/.test(f),
  )

function exportsOf(file, text) {
  if (/^supabase\/functions\/[^/]+\/index\.ts$/.test(file) || /^lambda\/[^/]+\/index\.js$/.test(file)) {
    return ['handler']
  }
  const names = new Set()
  for (const m of text.matchAll(/^export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z0-9_$]+)/gm)) names.add(m[1])
  for (const m of text.matchAll(/^export\s*\{([^}]+)\}/gm)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop().trim()
      if (name) names.add(name)
    }
  }
  if (/^export\s+default\b/m.test(text)) names.add('default')
  return [...names]
}

const expected = []
for (const f of files) {
  const text = git(`show ${BASE}:${f}`)
  for (const name of exportsOf(f, text)) expected.push(`${f}#${name}`)
}

const map = fs.existsSync(MAP) ? JSON.parse(fs.readFileSync(MAP, 'utf8')) : {}
if (args.has('--init')) {
  for (const key of expected) if (!map[key]) map[key] = { status: 'todo' }
  const sorted = Object.fromEntries(Object.keys(map).sort().map((k) => [k, map[k]]))
  fs.writeFileSync(MAP, JSON.stringify(sorted, null, 1) + '\n')
}

const cache = new Map()
const read = (rel) => {
  if (!cache.has(rel)) {
    const p = path.join(ROOT, rel)
    cache.set(rel, fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null)
  }
  return cache.get(rel)
}
const esc = (s) => s.replace(/[$]/g, '\\$')

function checkPy(ref) {
  const [file, fn] = ref.split(':')
  const text = read(file)
  if (text == null) return `missing file ${file}`
  if (!fn) return null
  const re = new RegExp(`^(?:async\\s+)?def\\s+${esc(fn)}\\s*\\(|^${esc(fn)}\\s*[:=]|^class\\s+${esc(fn)}\\b`, 'm')
  return re.test(text) ? null : `missing ${fn} in ${file}`
}

function checkFe(ref) {
  const [file, name] = ref.split(':')
  const text = read(file)
  if (text == null) return `missing file ${file}`
  if (!name) return null
  if (name === 'default') return /^export\s+default\b/m.test(text) ? null : `missing default export in ${file}`
  const re = new RegExp(
    `^export\\s+(?:async\\s+)?(?:function\\*?|const|let|class)\\s+${esc(name)}\\b|^export\\s*\\{[^}]*\\b${esc(name)}\\b[^}]*\\}`,
    'm',
  )
  return re.test(text) ? null : `missing export ${name} in ${file}`
}

const problems = []
const counts = { backend: 0, frontend: 0, removed: 0, todo: 0 }
for (const key of expected) {
  const entry = map[key]
  if (!entry) {
    problems.push(`${key}: not in feature-map.json`)
    counts.todo += 1
    continue
  }
  counts[entry.status] = (counts[entry.status] || 0) + 1
  if (entry.status === 'todo') continue
  if (entry.status === 'removed') {
    if (!entry.why) problems.push(`${key}: removed without a reason`)
    continue
  }
  if (entry.status === 'backend') {
    if (!entry.py) problems.push(`${key}: backend entry has no "py"`)
    else {
      const err = checkPy(entry.py)
      if (err) problems.push(`${key}: ${err}`)
    }
  }
  if (entry.status === 'frontend' && !entry.fe) problems.push(`${key}: frontend entry has no "fe"`)
  if (entry.fe) {
    const err = checkFe(entry.fe)
    if (err) problems.push(`${key}: ${err}`)
  }
}

// Routes the frontend calls must exist in the backend.
const feRoot = path.join(ROOT, 'frontend/src')
const routeFiles = []
const walk = (d) => {
  if (!fs.existsSync(d)) return
  for (const f of fs.readdirSync(d)) {
    const p = path.join(d, f)
    if (fs.statSync(p).isDirectory()) walk(p)
    else if (/\.(js|jsx)$/.test(f)) routeFiles.push(p)
  }
}
walk(feRoot)
const backendRoutes = new Set()
if (fs.existsSync(path.join(ROOT, 'backend/app/main.py'))) {
  const out = execSync(
    `uv run --quiet python -c "import json; from app.main import app; s=app.openapi(); print(json.dumps([[m.upper(), p] for p, ops in s['paths'].items() for m in ops]))"`,
    { cwd: path.join(ROOT, 'backend'), encoding: 'utf8', env: { ...process.env, SUPABASE_URL: 'http://x' } },
  )
  for (const [method, p] of JSON.parse(out.trim().split('\n').pop())) {
    backendRoutes.add(`${method} ${p.replace(/\{[^}]+\}/g, '{}')}`)
  }
}
let routeCalls = 0
for (const f of routeFiles) {
  const text = fs.readFileSync(f, 'utf8')
  for (const m of text.matchAll(/api(Get|Post|Put|Patch|Delete|Job)\(\s*[`'"]([^`'"]+)[`'"]/g)) {
    routeCalls += 1
    const pathPart = m[2].split('?')[0].replace(/\$\{[^}]+\}/g, '{}')
    const method = m[1] === 'Job' ? 'POST' : m[1].toUpperCase()
    if (pathPart.startsWith('/jobs/')) continue
    const key = `${method} /api/v1${pathPart}`
    if (!backendRoutes.has(key)) problems.push(`${path.relative(ROOT, f)}: calls ${key}, no backend route`)
  }
}

// Frontend must not talk to Supabase data, OpenAI, or edge functions directly any more.
for (const f of routeFiles) {
  const rel = path.relative(ROOT, f)
  const text = fs.readFileSync(f, 'utf8')
  if (/supabase\s*\.\s*(from|rpc|functions)\s*\(|\.from\(\s*['"][a-z_]+['"]\s*\)\s*\.\s*(select|insert|update|upsert|delete)/.test(text)) {
    problems.push(`${rel}: still queries Supabase directly`)
  }
  if (/api\.openai\.com|VITE_OPENAI_API_KEY|VITE_OPENAI_LAMBDA_URL|VITE_RESEARCH_TRIGGER_URL/.test(text)) {
    problems.push(`${rel}: still reaches OpenAI / Lambda directly`)
  }
}

console.log(`exports: ${expected.length}  backend: ${counts.backend}  frontend: ${counts.frontend}  removed: ${counts.removed}  todo: ${counts.todo}`)
console.log(`frontend API calls checked: ${routeCalls}  backend routes: ${backendRoutes.size}`)
if (args.has('--todo')) {
  for (const key of expected) if (!map[key] || map[key].status === 'todo') console.log(`todo ${key}`)
}
if (problems.length) {
  console.log(`\n${problems.length} problem(s):`)
  for (const p of problems) console.log(`  - ${p}`)
  process.exitCode = 1
} else {
  console.log('OK')
}

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { CACHE_DIR, requireEnv } from './env.js'

const PAGE = 500

/** Paged Supabase REST read with the anon key — same access the browser app has. */
async function fetchTable(table, select) {
  const url = requireEnv('VITE_SUPABASE_URL')
  const key = requireEnv('VITE_SUPABASE_ANON_KEY')
  const rows = []

  for (let from = 0; ; from += PAGE) {
    const endpoint = `${url}/rest/v1/${table}?select=${encodeURIComponent(select)}`
    const res = await fetch(endpoint, {
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        Range: `${from}-${from + PAGE - 1}`,
      },
    })
    if (!res.ok) throw new Error(`${table}: HTTP ${res.status} ${await res.text()}`)
    const page = await res.json()
    rows.push(...page)
    if (page.length < PAGE) break
  }
  return rows
}

const TABLES = {
  siteResearch: ['automatisor_site_research', 'site_id,account_id,site_level_context,updated_at'],
  accountResearch: ['automatisor_account_research', 'account_id,account_level_context,updated_at'],
  sites: ['account_sites', 'site_id,account_id,full_address,street,city,state,zip'],
  accounts: ['accounts', 'account_id,company_name,account_domain'],
}

/**
 * Load every table the ICP run needs.
 *
 * `cache: false` goes straight to Supabase and writes nothing to disk — what the caller gets is
 * the research as it stands right now. The server uses that on every run: a shared tool ranking
 * sites against a stale copy of the research is worse than a slow one.
 *
 * The file cache stays for terminal work, where the same corpus is re-read dozens of times and
 * re-downloading ~4MB each run is pure waste. `refresh: true` refills it.
 */
export async function loadCorpus({ refresh = false, cache = true } = {}) {
  const out = {}

  if (!cache) {
    for (const [name, [table, select]] of Object.entries(TABLES)) {
      out[name] = await fetchTable(table, select)
    }
    return out
  }

  if (!existsSync(CACHE_DIR)) mkdirSync(CACHE_DIR, { recursive: true })
  for (const [name, [table, select]] of Object.entries(TABLES)) {
    const path = resolve(CACHE_DIR, `${name}.json`)
    if (!refresh && existsSync(path)) {
      out[name] = JSON.parse(readFileSync(path, 'utf8'))
      continue
    }
    const rows = await fetchTable(table, select)
    writeFileSync(path, JSON.stringify(rows))
    out[name] = rows
  }
  return out
}

export function addressOf(site) {
  if (!site) return ''
  return (
    site.full_address || [site.street, site.city, site.state, site.zip].filter(Boolean).join(', ')
  )
}

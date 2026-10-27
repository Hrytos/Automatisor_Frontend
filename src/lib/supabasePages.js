import { supabase } from './supabaseClient.js'

/** PostgREST returns at most this many rows unless the query sets a range. */
export const SUPABASE_PAGE_SIZE = 1000

/** `.in()` filters go on the URL. Keep each list short enough to avoid a 400. */
export const SUPABASE_IN_CHUNK = 80

/**
 * Read every matching row. `build` must return a new filtered query each call.
 * `orderColumn` keeps pages stable; without it Postgres can skip or repeat rows.
 */
export async function selectAll(build, { orderColumn } = {}) {
  const rows = []
  let from = 0
  while (true) {
    let query = build()
    if (orderColumn) query = query.order(orderColumn, { ascending: true })
    const { data, error } = await query.range(from, from + SUPABASE_PAGE_SIZE - 1)
    if (error) throw error
    const page = data || []
    rows.push(...page)
    if (page.length < SUPABASE_PAGE_SIZE) return rows
    from += SUPABASE_PAGE_SIZE
  }
}

/**
 * Chunk an `.in()` list and page each chunk. `filter` adds eq/order constraints
 * and must return the query.
 */
export async function selectAllIn(table, columns, column, ids, { orderColumn, filter } = {}) {
  const unique = [...new Set((ids || []).filter(Boolean))]
  if (!unique.length) return []
  const rows = []
  for (let i = 0; i < unique.length; i += SUPABASE_IN_CHUNK) {
    const chunk = unique.slice(i, i + SUPABASE_IN_CHUNK)
    const page = await selectAll(
      () => {
        let query = supabase.from(table).select(columns).in(column, chunk)
        if (filter) query = filter(query)
        return query
      },
      { orderColumn },
    )
    rows.push(...page)
  }
  return rows
}

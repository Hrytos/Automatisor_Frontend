/** PostgREST returns at most this many rows unless the query sets a range. */
const PAGE_SIZE = 1000

/**
 * Read every matching row. `build` must return a new filtered query each call.
 * `orderColumn` keeps pages stable.
 */
export async function selectAll(supabase, build, orderColumn?: string) {
  const rows = []
  let from = 0
  while (true) {
    let query = build()
    if (orderColumn) query = query.order(orderColumn, { ascending: true })
    const { data, error } = await query.range(from, from + PAGE_SIZE - 1)
    if (error) throw error
    const page = data || []
    rows.push(...page)
    if (page.length < PAGE_SIZE) return rows
    from += PAGE_SIZE
  }
}

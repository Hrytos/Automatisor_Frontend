export const PLAN_DIVIDER_ROW_ID = '__plan_queue_divider__'

export function isPlanDividerRow(record) {
  return record?._rowKind === 'plan-divider'
}

/**
 * Split portfolio rows into processed (plan-eligible) then queued, with a divider row between.
 */
export function buildPortfolioPartitionedRows(rows, { isProcessed, showDivider, dividerMeta } = {}) {
  const list = rows || []
  if (!showDivider) {
    return list.map((row) => ({ ...row, _rowKind: 'account' }))
  }

  const processed = []
  const queued = []
  for (const row of list) {
    if (isProcessed(row.id)) processed.push(row)
    else queued.push(row)
  }

  if (!queued.length) {
    return processed.map((row) => ({ ...row, _rowKind: 'account' }))
  }

  const out = processed.map((row) => ({ ...row, _rowKind: 'account' }))
  out.push({
    id: PLAN_DIVIDER_ROW_ID,
    _rowKind: 'plan-divider',
    _dividerMeta: dividerMeta || {},
  })
  out.push(...queued.map((row) => ({ ...row, _rowKind: 'account' })))
  return out
}

/** Ant Design column render wrapper — first column passes colSpan, others pass 0. */
export function wrapColumnForPlanDivider(colSpan, render) {
  return (value, record, index) => {
    if (isPlanDividerRow(record)) {
      if (colSpan) {
        return {
          children: value,
          props: { colSpan },
        }
      }
      return { props: { colSpan: 0 } }
    }
    if (typeof render === 'function') return render(value, record, index)
    return value
  }
}

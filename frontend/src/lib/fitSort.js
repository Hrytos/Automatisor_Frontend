import { columnSortIcon } from '../components/SortToggleIcon.jsx'

/** Shared fitment ordering — best (High / Yes) first when sorting ascending rank. */

export const SOLUTION_FIT_RANK = { Yes: 0, Maybe: 1, No: 2 }
export const ICP_FITMENT_RANK = { High: 0, Medium: 1, Low: 2, Unranked: 3 }

export const DEFAULT_FIT_SORT_DIR = 'desc'

export function solutionFitRank(value) {
  return SOLUTION_FIT_RANK[value] ?? 99
}

export function icpFitmentRank(value) {
  const key = String(value || '').trim()
  if (!key) return ICP_FITMENT_RANK.Unranked
  return ICP_FITMENT_RANK[key] ?? ICP_FITMENT_RANK.Unranked
}

/** Ant Design sorter: ascend puts best fitment first. */
export function compareSolutionFitAsc(a, b) {
  return solutionFitRank(a) - solutionFitRank(b)
}

export function compareIcpFitmentAsc(a, b) {
  return icpFitmentRank(a) - icpFitmentRank(b)
}

export function compareNullablePercentDesc(a, b) {
  return (b ?? -1) - (a ?? -1)
}

/**
 * Bar columns (Solution Fit / ICP Fit): more High/Yes first, fewer Low/No first.
 * @param {{ key: string }[]} bands — e.g. ICP_FIT_BANDS or SOLUTION_FIT_BANDS
 */
export function compareBandCountsAsc(countsA, countsB, bands) {
  const list = bands || []
  for (const { key } of list) {
    const av = countsA?.[key] || 0
    const bv = countsB?.[key] || 0
    const preferLower = key === 'Low' || key === 'No'
    if (preferLower) {
      if (av !== bv) return av - bv
    } else if (bv !== av) {
      return bv - av
    }
  }
  return 0
}

export function comparePortfolioFitRowsAsc(rowA, rowB, { percentKey, countsKey, bands }) {
  const av = rowA[percentKey]
  const bv = rowB[percentKey]
  if (av != null || bv != null) {
    const pct = (bv ?? -1) - (av ?? -1)
    if (pct !== 0) return pct
  }
  return compareBandCountsAsc(rowA[countsKey], rowB[countsKey], bands)
}

export function sortRowsByIcpFitmentDesc(rows, getFitment = (r) => r.fitment) {
  return [...rows].sort((a, b) => compareIcpFitmentAsc(getFitment(a), getFitment(b)))
}

export function sortRowsBySolutionFitDesc(rows, getFitment = (r) => r.fitment) {
  return [...rows].sort((a, b) => compareSolutionFitAsc(getFitment(a), getFitment(b)))
}

export function applyFitSortDir(sign, compareAsc) {
  return sign * compareAsc
}

/** sign: desc => 1 (best first when compareAsc is rank-based) */
export function fitSortSign(direction) {
  return direction === 'asc' ? -1 : 1
}

/** A column the user can rank: a fitment result is on screen. Queued, processing, and empty are not. */
export function isFitResultState(state) {
  return state === 'ready' || state === 'noMatch'
}

/**
 * Order rows that have fitment. Rows still queued, processing, or empty stay after them
 * in their current order, in both directions.
 */
export function comparePresentFit(hasA, hasB, rankedCompare) {
  if (hasA && hasB) return rankedCompare
  if (hasA === hasB) return 0
  return hasA ? -1 : 1
}

export const icpFitmentColumnSorter = {
  sorter: (a, b) => compareIcpFitmentAsc(a.fitment, b.fitment),
  defaultSortOrder: 'ascend',
  sortIcon: columnSortIcon,
}

export const solutionFitColumnSorter = {
  sorter: (a, b) => compareSolutionFitAsc(a.fitment, b.fitment),
  defaultSortOrder: 'ascend',
  sortIcon: columnSortIcon,
}

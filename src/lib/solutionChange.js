/** Collapse immaterial formatting differences before comparing solution fields. */
export function normalizeSolutionField(text) {
  return String(text ?? '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) =>
      line
        .replace(/[\u00a0\t]+/g, ' ')
        .replace(/[ \t]+/g, ' ')
        .trim()
        .replace(/[.,;:!?]+$/g, ''),
    )
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function normalizeSolutionRow(solution) {
  return {
    key: solution.key,
    name: normalizeSolutionField(solution.name),
    description: normalizeSolutionField(solution.description),
    goodFit: normalizeSolutionField(solution.goodFit),
    badFit: normalizeSolutionField(solution.badFit),
  }
}

/** Stable signature ignoring whitespace-only and trailing-punctuation-only edits. */
export function solutionsMaterialSignature(list) {
  const rows = (list || []).map(normalizeSolutionRow)
  rows.sort((a, b) => String(a.key).localeCompare(String(b.key), undefined, { numeric: true }))
  return JSON.stringify(rows)
}

export function hasMaterialSolutionChanges(before, after) {
  return solutionsMaterialSignature(before) !== solutionsMaterialSignature(after)
}

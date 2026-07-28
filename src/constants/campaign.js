export const DEPARTMENTS = ['Fulfillment', 'Distribution', 'C-Suite']
export const SENIORITIES = ['C-Suite', 'Functional Leadership', 'Mid-level Management', 'Execution']

export function allDepartmentSeniorityPairs() {
  const pairs = []
  for (const department of DEPARTMENTS) {
    for (const seniority of SENIORITIES) {
      pairs.push({ department, seniority, key: `${department}::${seniority}` })
    }
  }
  return pairs
}

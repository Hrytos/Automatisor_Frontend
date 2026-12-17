import { saveTeamSolutions } from '../../api/solution.js'
import { saveOrUpdateIcpSegmentByCriteria } from '../icpSegments.js'

export async function saveOnboardingSolution({ name, description, goodFitText, badFitText }) {
  return saveTeamSolutions([
    {
      key: 1,
      name: String(name || '').trim(),
      description: String(description || '').trim(),
      goodFit: String(goodFitText || '').trim(),
      badFit: String(badFitText || '').trim(),
    },
  ])
}

let activeIcpSave = null

export async function saveOnboardingIcpSegments(rankResults) {
  if (activeIcpSave) return activeIcpSave

  activeIcpSave = (async () => {
    const saved = []
    for (const row of rankResults) {
      if (!row.ok) continue
      const savable = (row.rankings || []).filter((site) => site.fitment !== 'Unranked')
      if (!savable.length) continue
      const finalCriteria = row.resolvedCriteria || row.criteria
      const segment = await saveOrUpdateIcpSegmentByCriteria({
        segmentName: finalCriteria,
        criteria: finalCriteria,
        matches: savable,
        source: 'onboarding',
        criteriaDisplay: row.criteriaDisplay || null,
      })
      if (segment) saved.push(segment)
    }
    return saved
  })()

  try {
    return await activeIcpSave
  } finally {
    activeIcpSave = null
  }
}

import { useEffect, useState } from 'react'
import IcpCriteriaSummary from './IcpCriteriaSummary.jsx'
import { formatCriteriaDisplay } from '../services/icpCriteriaDisplay.js'

function DiscoverCriteriaBlock({
  criteriaText,
  display = null,
  onDisplay,
  showFullCriteriaCollapse = false,
  title = 'Criteria',
  fetchDisplay = true,
  cardsOnly = false,
}) {
  const text = String(criteriaText || '').trim()
  const [loading, setLoading] = useState(false)
  const [localDisplay, setLocalDisplay] = useState(display)
  const [fetchedFor, setFetchedFor] = useState('')

  useEffect(() => {
    setLocalDisplay(display)
  }, [display])

  useEffect(() => {
    if (!fetchDisplay || !text) return undefined
    if (localDisplay || fetchedFor === text) return undefined

    let cancelled = false
    setLoading(true)
    void formatCriteriaDisplay(text).then((next) => {
      if (cancelled) return
      setLocalDisplay(next)
      setFetchedFor(text)
      onDisplay?.(next)
      setLoading(false)
    })
    return () => {
      cancelled = true
    }
    // onDisplay identity is unstable when passed inline from parents.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, localDisplay, fetchedFor])

  return (
    <IcpCriteriaSummary
      title={title}
      criteriaText={text}
      display={localDisplay}
      loading={loading}
      showFullCriteriaCollapse={showFullCriteriaCollapse}
      cardsOnly={cardsOnly}
    />
  )
}

export default DiscoverCriteriaBlock
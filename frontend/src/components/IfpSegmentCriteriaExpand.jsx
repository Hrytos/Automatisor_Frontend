import DiscoverCriteriaBlock from './DiscoverCriteriaBlock.jsx'
import { updateIcpCriteriaDisplay } from '../api/icp.js'

function IfpSegmentCriteriaExpand({ row, onDisplaySaved, cardsOnly = false }) {
  const icpId = row?.icpId || row?.key
  return (
    <div className="ifp-segment-criteria-expand" style={{ padding: cardsOnly ? 0 : '4px 8px 8px' }}>
      <DiscoverCriteriaBlock
        criteriaText={row.criteria}
        display={row.criteriaDisplay}
        showFullCriteriaCollapse={!cardsOnly}
        cardsOnly={cardsOnly}
        onDisplay={(display) => {
          if (!display || !icpId) return
          void updateIcpCriteriaDisplay(icpId, display)
            .then((updated) => onDisplaySaved?.(updated))
            .catch((err) => {
              console.warn('[ifp] failed to save criteria display', err?.message || err)
            })
        }}
      />
    </div>
  )
}

export default IfpSegmentCriteriaExpand
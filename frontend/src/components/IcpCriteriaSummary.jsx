import { Card, Collapse, Spin, Typography } from 'antd'
import IcpCriteriaCards from './IcpCriteriaCards.jsx'
import { borderGray } from '../tagStyles.js'

const { Text } = Typography

function LegacyCriteriaParagraph({ title, text }) {
  return (
    <Card size="small" title={title} style={{ borderColor: borderGray, marginBottom: 20, maxWidth: 720 }}>
      <Text style={{ color: 'rgba(0,0,0,0.85)', whiteSpace: 'pre-wrap' }}>{text}</Text>
    </Card>
  )
}

function IcpCriteriaSummary({
  title = 'Finalised criteria',
  criteriaText = '',
  display = null,
  loading = false,
  showFullCriteriaCollapse = false,
  sectionLabel = 'Criteria',
  cardsOnly = false,
}) {
  const text = String(criteriaText || '').trim()
  if (!text && !display && !loading) return null

  const showCards = Boolean(display?.cards?.length)

  return (
    <div
      className="icp-criteria-summary"
      style={{ marginBottom: cardsOnly ? 0 : 20, width: '100%', maxWidth: '100%' }}
    >
      {showCards ? (
        <IcpCriteriaCards display={display} sectionLabel={sectionLabel} />
      ) : loading ? (
        <div className="icp-criteria-loading-hint">
          <Spin size="small" />
          <Text type="secondary">Preparing criteria summary…</Text>
        </div>
      ) : cardsOnly ? null : (
        <LegacyCriteriaParagraph title={title} text={text} />
      )}

      {showCards && text && !cardsOnly ? (
        <Collapse
          style={{ marginTop: 12 }}
          size={showFullCriteriaCollapse ? undefined : 'small'}
          items={[
            {
              key: 'full',
              label: showFullCriteriaCollapse ? 'Full criteria' : 'View full criteria',
              children: (
                <Text style={{ color: 'rgba(0,0,0,0.85)', whiteSpace: 'pre-wrap', display: 'block' }}>{text}</Text>
              ),
            },
          ]}
        />
      ) : null}
    </div>
  )
}

export default IcpCriteriaSummary
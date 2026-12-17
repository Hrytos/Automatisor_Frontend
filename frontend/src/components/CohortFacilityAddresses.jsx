import { Space, Tag, Typography } from 'antd'
import { EnvironmentOutlined } from '@ant-design/icons'
import { primaryTagStyle, circleTagStyle } from '../tagStyles.js'

const VISIBLE_FACILITY_COUNT = 2

const { Text } = Typography

const addressTagStyle = {
  ...primaryTagStyle,
  whiteSpace: 'normal',
  wordBreak: 'break-word',
  overflowWrap: 'anywhere',
  maxWidth: '100%',
  margin: 0,
  fontWeight: 400,
  lineHeight: 1.45,
  padding: '4px 10px',
  display: 'inline-flex',
  alignItems: 'flex-start',
  gap: 6,
  textAlign: 'left',
}

/** Selected cohort sites — address pills aligned with signal tags (Prospect table). */
export default function CohortFacilityAddresses({ addresses = [] }) {
  const list = (addresses || []).map((a) => String(a || '').trim()).filter(Boolean)
  if (!list.length) {
    return (
      <Text type="secondary" className="cohort-facility-addresses cohort-facility-addresses--empty">
        —
      </Text>
    )
  }
  const visible = list.slice(0, VISIBLE_FACILITY_COUNT)
  const overflow = list.length - visible.length

  return (
    <Space
      orientation="vertical"
      size={6}
      className="cohort-facility-addresses"
      style={{ alignItems: 'flex-start', width: '100%' }}
    >
      {visible.map((address, index) => (
        <Tag key={`${index}-${address}`} style={addressTagStyle} className="cohort-facility-addresses__tag">
          <EnvironmentOutlined className="cohort-facility-addresses__icon" aria-hidden />
          <span>{address}</span>
        </Tag>
      ))}
      {overflow > 0 ? <Tag style={circleTagStyle}>+{overflow}</Tag> : null}
    </Space>
  )
}

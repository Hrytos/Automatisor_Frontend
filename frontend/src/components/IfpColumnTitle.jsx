import { Tooltip, Typography } from 'antd'
import { InfoCircleOutlined } from '@ant-design/icons'
import { IFP_COLUMN_LABEL, IFP_COLUMN_TOOLTIP } from '../copy/productLabels.js'

const { Text } = Typography

/** Table header: IFP Fitment with tooltip for Ideal Facility Profile. */
export default function IfpColumnTitle({ suffix = null, count = null }) {
  const showCount = count != null && Number(count) > 0
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
      {IFP_COLUMN_LABEL}
      {showCount ? (
        <Text type="secondary" style={{ fontWeight: 400 }}>
          ({count})
        </Text>
      ) : null}
      <Tooltip title={IFP_COLUMN_TOOLTIP}>
        <InfoCircleOutlined
          aria-label={IFP_COLUMN_TOOLTIP}
          style={{ fontSize: 12, color: 'rgba(0, 0, 0, 0.45)', cursor: 'help' }}
          onClick={(event) => event.stopPropagation()}
        />
      </Tooltip>
      {suffix}
    </span>
  )
}

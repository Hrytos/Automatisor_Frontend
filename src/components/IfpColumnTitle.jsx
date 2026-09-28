import { Tooltip } from 'antd'
import { InfoCircleOutlined } from '@ant-design/icons'
import { IFP_COLUMN_LABEL, IFP_COLUMN_TOOLTIP } from '../copy/productLabels.js'

/** Table header: IFP Fitment with tooltip for Ideal Facility Profile. */
export default function IfpColumnTitle({ suffix = null }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      {IFP_COLUMN_LABEL}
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

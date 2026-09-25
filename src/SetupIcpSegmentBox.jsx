import { Typography, Input } from 'antd'
import { CheckCircleFilled } from '@ant-design/icons'

import { borderGray, primaryTagStyle } from './tagStyles.js'

const { Text } = Typography
const { TextArea } = Input

/** Split-box row: fixed ideal facility profile index label on the left, criteria on the right. */
function SetupIcpSegmentBox({ index, value, onChange, confirmed = false }) {
  const editable = typeof onChange === 'function'

  return (
    <div className="setup-icp-segment-box" style={{ borderColor: borderGray }}>
      <div
        className="setup-icp-segment-label"
        style={{
          borderRight: `1px solid ${borderGray}`,
          background: primaryTagStyle.background,
          color: primaryTagStyle.color,
        }}
      >
        <Text style={{ color: 'inherit' }}>Ideal facility profile {index + 1}</Text>
      </div>
      <div className="setup-icp-segment-content">
        <div className="setup-icp-segment-body">
          {editable ? (
            <TextArea
              className="setup-icp-segment-input"
              variant="borderless"
              value={value}
              autoSize={{ minRows: 1 }}
              onChange={onChange}
            />
          ) : (
            <Text className="setup-icp-segment-readonly">{value}</Text>
          )}
        </div>
        {confirmed ? <CheckCircleFilled className="setup-icp-segment-status" aria-label="Confirmed" /> : null}
      </div>
    </div>
  )
}

export default SetupIcpSegmentBox

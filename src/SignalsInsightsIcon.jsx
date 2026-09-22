import { Tooltip } from 'antd'
import { BulbOutlined, LoadingOutlined } from '@ant-design/icons'
import { brandOrange } from './tagStyles.js'

/**
 * Opens account- or site-level signals & insights drawer when state is "ready".
 */
function SignalsInsightsIcon({
  state = 'empty',
  onClick,
  title = 'Signals & insights',
  processingLabel = 'Processing signals…',
}) {
  const ready = state === 'ready'
  const processing = state === 'processing' || state === 'queued'
  const disabled = !ready

  const icon = processing ? (
    <LoadingOutlined spin style={{ fontSize: 17, color: brandOrange }} />
  ) : (
    <BulbOutlined
      style={{
        fontSize: 17,
        color: ready ? brandOrange : 'rgba(0,0,0,0.22)',
      }}
    />
  )

  const tooltip = processing ? processingLabel : ready ? title : 'Signals not available yet'

  return (
    <Tooltip title={tooltip}>
      <button
        type="button"
        aria-label={title}
        disabled={disabled}
        onClick={(e) => {
          e.stopPropagation()
          if (ready) onClick?.()
        }}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 'auto',
          height: 'auto',
          padding: 0,
          border: 'none',
          background: 'transparent',
          cursor: ready ? 'pointer' : 'default',
          flexShrink: 0,
          lineHeight: 0,
        }}
      >
        {icon}
      </button>
    </Tooltip>
  )
}

export default SignalsInsightsIcon

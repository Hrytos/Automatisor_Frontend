import { Tooltip } from 'antd'
import { BulbOutlined, LoadingOutlined, RightOutlined } from '@ant-design/icons'
import { brandOrange } from './tagStyles.js'

const baseStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  height: 24,
  padding: '0 9px',
  borderRadius: 999,
  border: '1px solid transparent',
  fontSize: 12,
  fontWeight: 600,
  lineHeight: 1,
  whiteSpace: 'nowrap',
  flexShrink: 0,
  background: 'transparent',
}

/**
 * Opens account- or site-level signals & insights drawer when state is "ready".
 * Shown as a labeled pill so it reads as a button, not a decoration.
 */
function SignalsInsightsIcon({
  state = 'empty',
  onClick,
  title = 'Signals & insights',
  processingLabel = 'Processing signals…',
  // Shown on hover while there are no signals: says what unlocks them, not that something is missing.
  emptyLabel = 'Signals unlock once a facility is researched',
}) {
  const ready = state === 'ready'
  const processing = state === 'processing'
  const queued = state === 'queued'
  const disabled = !ready

  const tooltip = processing
    ? processingLabel
    : queued
      ? 'Waiting for a processing slot'
      : ready
        ? `Open ${title.toLowerCase()}`
        : emptyLabel
  const label = processing ? 'Processing' : 'Signals'

  const style = ready
    ? {
        ...baseStyle,
        color: brandOrange,
        background: 'rgba(242, 92, 25, 0.08)',
        borderColor: 'rgba(242, 92, 25, 0.45)',
        cursor: 'pointer',
      }
    : {
        ...baseStyle,
        color: processing ? brandOrange : 'rgba(0,0,0,0.35)',
        background: 'rgba(0,0,0,0.03)',
        borderColor: 'rgba(0,0,0,0.12)',
        cursor: 'default',
      }

  return (
    <Tooltip
      title={tooltip}
      placement="topLeft"
      zIndex={1200}
      getPopupContainer={() => document.body}
    >
      <button
        type="button"
        className={ready ? 'signals-pill signals-pill-ready' : 'signals-pill'}
        aria-label={title}
        disabled={disabled}
        onClick={(e) => {
          e.stopPropagation()
          if (ready) onClick?.()
        }}
        style={style}
      >
        {processing ? <LoadingOutlined spin style={{ fontSize: 13 }} /> : <BulbOutlined style={{ fontSize: 13 }} />}
        {label}
        {ready ? <RightOutlined style={{ fontSize: 9 }} /> : null}
      </button>
    </Tooltip>
  )
}

export default SignalsInsightsIcon

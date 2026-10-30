import { LoadingOutlined } from '@ant-design/icons'
import { Tag, Tooltip, Typography } from 'antd'
import { brandOrange, primaryTagStyle } from './tagStyles.js'
import { CELL_STATE, emptyHintForKind } from './lib/portfolioCellState.js'

const { Text } = Typography

export function PortfolioMetricCell({
  state,
  kind,
  label = 'Processing',
  children,
  emptyHint,
  onClick,
  showEmptyHint = false,
}) {
  const hint = emptyHint ?? emptyHintForKind(kind)
  const clickable = Boolean(onClick && state === CELL_STATE.READY)

  if (state === CELL_STATE.PROCESSING) {
    return (
      <Tag style={primaryTagStyle} icon={<LoadingOutlined spin style={{ color: brandOrange }} />}>
        {label}
      </Tag>
    )
  }

  if (state === CELL_STATE.QUEUED) {
    return <Tag color="default">Queued</Tag>
  }

  if (state === CELL_STATE.NO_MATCH) {
    return (
      <Tooltip title="Scored against your ideal facility profiles — no profile matched this site">
        <Text type="secondary">No match</Text>
      </Tooltip>
    )
  }

  if (state === CELL_STATE.ERROR) {
    return (
      <Tooltip title="AI processing paused — try again later">
        <Text type="warning">Paused</Text>
      </Tooltip>
    )
  }

  if (state === CELL_STATE.READY) {
    return (
      <div onClick={onClick} style={{ cursor: clickable ? 'pointer' : undefined, width: '100%' }}>
        {children}
      </div>
    )
  }

  if (showEmptyHint && hint) {
    return (
      <Tooltip title={hint}>
        <Text type="secondary">—</Text>
      </Tooltip>
    )
  }

  return <Text type="secondary">—</Text>
}

export default PortfolioMetricCell

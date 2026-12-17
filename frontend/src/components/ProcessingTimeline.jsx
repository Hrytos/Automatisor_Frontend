import { useEffect, useState } from 'react'
import { Tooltip } from 'antd'
import { ClockCircleOutlined } from '@ant-design/icons'
import { formatResearchWindowLeft, researchWindowRemaining } from '../lib/researchWindow.js'

export default function ProcessingTimeline({ startedAt, eta = false, tooltip }) {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [])

  const percent = researchWindowRemaining(startedAt, now) * 100
  const timeLeft = formatResearchWindowLeft(startedAt, now)
  // "Available in 18 hrs"; once the 24 hours have passed, "Available soon".
  const label = eta
    ? timeLeft
      ? `Available in ${timeLeft}`
      : 'Available soon'
    : timeLeft
      ? `${timeLeft} left`
      : 'Almost done'

  const capsule = (
    <span
      className={eta ? 'processing-timeline processing-timeline-eta' : 'processing-timeline'}
      role="status"
      aria-label={tooltip ? `${tooltip}. ${label}` : label}
    >
      <span className="processing-timeline-liquid" style={{ width: `${percent}%` }} aria-hidden />
      <span className="processing-timeline-label">
        {eta ? null : <ClockCircleOutlined />}
        {label}
      </span>
    </span>
  )

  if (!tooltip) return capsule
  return <Tooltip title={tooltip}>{capsule}</Tooltip>
}

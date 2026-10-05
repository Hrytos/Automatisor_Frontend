import { useEffect, useState } from 'react'
import { ClockCircleOutlined } from '@ant-design/icons'
import { formatResearchWindowLeft, researchWindowRemaining } from '../lib/researchWindow.js'

export default function ProcessingTimeline({ startedAt }) {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [])

  const percent = researchWindowRemaining(startedAt, now) * 100
  const timeLeft = formatResearchWindowLeft(startedAt, now)

  return (
    <span className="processing-timeline" role="status" aria-label={`${timeLeft} left`}>
        <span className="processing-timeline-liquid" style={{ width: `${percent}%` }} aria-hidden />
      <span className="processing-timeline-label">
        <ClockCircleOutlined />
        {timeLeft}
      </span>
    </span>
  )
}

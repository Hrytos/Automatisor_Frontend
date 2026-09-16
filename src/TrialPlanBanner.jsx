import { useEffect, useState } from 'react'
import { ClockCircleOutlined } from '@ant-design/icons'
import { getTeamPlanContext } from './plans/index.js'
import { getTrialStatus } from './plans/trialExpiry.js'
import { brandOrange } from './tagStyles.js'

function TrialPlanBanner() {
  const [banner, setBanner] = useState(null)

  useEffect(() => {
    getTeamPlanContext()
      .then((ctx) => {
        const status = getTrialStatus(ctx)
        if (status.kind !== 'active') return
        const urgent = status.daysLeft != null && status.daysLeft <= 3
        let label = 'Free trial active'
        if (status.daysLeft === 1) label = 'Free trial active · 1 day remaining'
        else if (status.daysLeft != null) label = `Free trial active · ${status.daysLeft} days remaining`
        setBanner({ label, urgent })
      })
      .catch((err) => console.error('Failed to load trial status', err))
  }, [])

  if (!banner) return null

  return (
    <div
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 8,
        marginBottom: 12,
        color: banner.urgent ? '#cf1322' : brandOrange,
        fontWeight: 600,
        fontSize: 14,
        lineHeight: 1.4,
      }}
    >
      <ClockCircleOutlined style={{ fontSize: 15 }} />
      <span>{banner.label}</span>
    </div>
  )
}

export default TrialPlanBanner

import { useEffect, useState } from 'react'
import { ClockCircleOutlined, CloseOutlined } from '@ant-design/icons'
import { Tooltip } from 'antd'
import { getTeamPlanContext } from './plans/index.js'
import { getTrialStatus } from './plans/trialExpiry.js'
import { brandNavy, brandOrange } from './tagStyles.js'

const DISMISS_KEY = 'automatisor_trial_banner_dismissed'

function readDismissed() {
  try {
    return sessionStorage.getItem(DISMISS_KEY) === '1'
  } catch {
    return false
  }
}

function TrialPlanBanner({ collapsed = false }) {
  const [banner, setBanner] = useState(null)
  const [dismissed, setDismissed] = useState(readDismissed)

  useEffect(() => {
    let cancelled = false
    getTeamPlanContext()
      .then((ctx) => {
        if (cancelled) return
        const status = getTrialStatus(ctx)
        if (status.kind !== 'active') {
          setBanner(null)
          return
        }
        const urgent = status.daysLeft != null && status.daysLeft <= 3
        let label = 'Free trial active'
        if (status.daysLeft === 1) label = 'Free trial active · 1 day remaining'
        else if (status.daysLeft != null) label = `Free trial active · ${status.daysLeft} days remaining`
        setBanner({ label, urgent })
      })
      .catch((err) => console.error('Failed to load trial status', err))
    return () => {
      cancelled = true
    }
  }, [])

  if (!banner || dismissed) return null

  const dismiss = () => {
    try {
      sessionStorage.setItem(DISMISS_KEY, '1')
    } catch {
      /* ignore private-mode storage failures */
    }
    setDismissed(true)
  }

  const color = banner.urgent ? '#cf1322' : brandOrange

  const closeButton = (
    <button
      type="button"
      aria-label="Dismiss free trial notice"
      onClick={dismiss}
      style={{
        border: 'none',
        background: 'transparent',
        padding: 0,
        margin: 0,
        cursor: 'pointer',
        color: brandNavy,
        display: 'flex',
        flexShrink: 0,
        lineHeight: 0,
        fontSize: 12,
      }}
    >
      <CloseOutlined />
    </button>
  )

  if (collapsed) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4, marginBottom: 8 }}>
        <Tooltip title={banner.label} placement="right">
          <ClockCircleOutlined style={{ fontSize: 16, color }} />
        </Tooltip>
        {closeButton}
      </div>
    )
  }

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 6,
        marginBottom: 8,
        padding: '8px 8px',
        borderRadius: 8,
        background: 'rgba(255,255,255,0.55)',
      }}
    >
      <ClockCircleOutlined style={{ fontSize: 14, color, marginTop: 2, flexShrink: 0 }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ color, fontWeight: 600, fontSize: 12, lineHeight: 1.35 }}>{banner.label}</div>
      </div>
      {closeButton}
    </div>
  )
}

export default TrialPlanBanner

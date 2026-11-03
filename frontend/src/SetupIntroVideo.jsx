import { useEffect } from 'react'
import { Button, Typography } from 'antd'
import { brandNavy } from './tagStyles.js'

const { Text } = Typography

const VIMEO_EMBED_SRC =
  'https://player.vimeo.com/video/1229521236?badge=0&autopause=0&player_id=0&app_id=58479&autoplay=1&muted=1&title=0&byline=0&portrait=0&responsive=1'

function SetupIntroVideo({ showSuccessButton, showFailureButton, onContinue }) {
  useEffect(() => {
    const existing = document.querySelector('script[data-vimeo-player-api]')
    if (existing) return undefined
    const script = document.createElement('script')
    script.src = 'https://player.vimeo.com/api/player.js'
    script.async = true
    script.dataset.vimeoPlayerApi = '1'
    document.body.appendChild(script)
    return undefined
  }, [])

  const showCta = showSuccessButton || showFailureButton

  return (
    <div className="setup-intro-video-content">
      <div className="setup-intro-video-player">
        <iframe
          src={VIMEO_EMBED_SRC}
          title="Automatisor - Facility Intelligence for Material Handling Automation Providers"
          allow="autoplay; fullscreen; picture-in-picture; clipboard-write; encrypted-media; web-share"
          referrerPolicy="strict-origin-when-cross-origin"
        />
      </div>

      {!showCta ? (
        <Text type="secondary" style={{ display: 'block', textAlign: 'center', marginTop: 16 }}>
          Preparing your offering research in the background…
        </Text>
      ) : null}

      {showSuccessButton ? (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, marginTop: 24 }}>
          <Button type="primary" size="large" className="force-orange-btn" onClick={onContinue}>
            Your research is ready — continue
          </Button>
          <Text type="secondary" style={{ fontSize: 13 }}>
            You can keep watching or continue to review your solutions.
          </Text>
        </div>
      ) : null}

      {showFailureButton ? (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, marginTop: 24 }}>
          <Text style={{ color: brandNavy, textAlign: 'center' }}>
            We couldn&apos;t auto-detect offerings. You can add your solution on the next screen.
          </Text>
          <Button type="primary" size="large" className="force-orange-btn" onClick={onContinue}>
            Continue setup
          </Button>
        </div>
      ) : null}
    </div>
  )
}

export default SetupIntroVideo

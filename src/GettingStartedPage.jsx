import { useEffect } from 'react'
import { Typography } from 'antd'

const { Paragraph } = Typography

const STORYLANE_DEMO_SRC = 'https://app.storylane.io/demo/kxt8gykqezim?embed=inline'

const STORYLANE_A11Y_SUMMARY =
  'Automatisor is a sales pipeline tool for warehouse automation vendors. This demo covers three capabilities: identifying which warehouse facilities to prospect, evaluating fit against your ideal customer profile, and generating personalized outreach campaigns.'

function GettingStartedPage() {
  useEffect(() => {
    const existing = document.querySelector('script[data-storylane-embed]')
    if (existing) return undefined
    const script = document.createElement('script')
    script.async = true
    script.src = 'https://js.storylane.io/js/v2/storylane.js'
    script.dataset.storylaneEmbed = '1'
    script.dataset.verifyOrigin = ''
    document.body.appendChild(script)
    return undefined
  }, [])

  return (
    <div className="getting-started-page">
      <div className="getting-started-inner">
        <Paragraph type="secondary" className="getting-started-intro">
          Take the interactive tour while your account access is being enabled. Explore how Automatisor
          helps you prospect, score fit, and build outreach.
        </Paragraph>
        <div className="getting-started-embed">
          <div className="getting-started-embed-frame sl-embed">
            <iframe
              loading="lazy"
              className="sl-demo"
              src={STORYLANE_DEMO_SRC}
              name="sl-embed"
              title="Automatisor interactive product tour"
              allow="fullscreen"
              allowFullScreen
            />
          </div>
          <div aria-hidden="true" tabIndex={-1} className="getting-started-a11y-fallback">
            {STORYLANE_A11Y_SUMMARY}
          </div>
        </div>
      </div>
    </div>
  )
}

export default GettingStartedPage

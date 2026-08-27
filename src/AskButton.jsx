import { Button, Tooltip } from 'antd'
import askIcon from './assets/automatisor-icon-light.png'
import { brandOrange } from './tagStyles.js'
import { capture } from './lib/analytics.js'

const askButtonStyle = {
  background: brandOrange,
  borderColor: brandOrange,
  color: '#fff',
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
}

function AskButton({ onClick, disabled = false, trackEvent = 'ask clicked' }) {
  return (
    <Tooltip title="Ask Automatisor">
      <Button
        style={askButtonStyle}
        disabled={disabled}
        onClick={() => {
          if (trackEvent) capture(trackEvent, { surface: 'button' })
          onClick?.()
        }}
      >
        Ask <img src={askIcon} alt="" style={{ height: 14 }} />
      </Button>
    </Tooltip>
  )
}

export default AskButton

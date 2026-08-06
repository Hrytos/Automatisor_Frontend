import { Button, Tooltip } from 'antd'
import askIcon from './assets/automatisor-icon-light.png'
import { brandOrange } from './tagStyles.js'

const askButtonStyle = {
  background: brandOrange,
  borderColor: brandOrange,
  color: '#fff',
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
}

function AskButton({ onClick, disabled = false }) {
  return (
    <Tooltip title="Ask Automatisor">
      <Button style={askButtonStyle} onClick={onClick} disabled={disabled}>
        Ask <img src={askIcon} alt="" style={{ height: 14 }} />
      </Button>
    </Tooltip>
  )
}

export default AskButton

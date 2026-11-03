import { Tooltip } from 'antd'
import askIcon from './assets/automatisor-icon-light.png'
import { brandOrange } from './tagStyles.js'
import { capture } from './lib/analytics.js'

const askTagStyle = {
  background: brandOrange,
  color: '#fff',
  border: 'none',
  borderRadius: 999,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  cursor: 'pointer',
  font: 'inherit',
  padding: '2px 10px',
  lineHeight: 1.5,
}

function AskTag({ onClick }) {
  return (
    <Tooltip title="Ask Automatisor">
      <button
        type="button"
        style={askTagStyle}
        onClick={() => {
          capture('ask clicked', { surface: 'tag' })
          onClick?.()
        }}
      >
        Ask <img src={askIcon} alt="" style={{ height: 12 }} />
      </button>
    </Tooltip>
  )
}

export default AskTag

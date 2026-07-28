import { Tag, Tooltip } from 'antd'
import askIcon from './assets/automatisor-icon-light.png'
import { brandNavy } from './tagStyles.js'

const askTagStyle = {
  background: brandNavy,
  color: '#fff',
  border: 'none',
  borderRadius: 999,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  cursor: 'pointer',
}

function AskTag({ onClick }) {
  return (
    <Tooltip title="Ask Automatisor">
      <Tag style={askTagStyle} onClick={onClick}>
        Ask <img src={askIcon} alt="" style={{ height: 12 }} />
      </Tag>
    </Tooltip>
  )
}

export default AskTag

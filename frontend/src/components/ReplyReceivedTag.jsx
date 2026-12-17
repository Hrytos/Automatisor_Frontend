import { Tag } from 'antd'
import { replyReceivedTagStyle } from '../tagStyles.js'

/** The one "Reply received" label. Use it everywhere a reply is shown. */
export default function ReplyReceivedTag({ style }) {
  return (
    <Tag variant="filled" style={{ ...replyReceivedTagStyle, ...style }}>
      Reply received
    </Tag>
  )
}

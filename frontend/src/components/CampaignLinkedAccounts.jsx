import { Avatar, Tooltip, Typography } from 'antd'
import { avatarMaxStyle } from '../tagStyles.js'

const { Text } = Typography

const AVATAR_SIZE = 28
const MAX_VISIBLE = 4

/** Campaign list — linked account logos. */
export default function CampaignLinkedAccounts({ accounts = [], maxVisible = MAX_VISIBLE }) {
  const rows = Array.isArray(accounts) ? accounts.filter((a) => a?.id) : []
  if (!rows.length) {
    return (
      <Text type="secondary" className="campaign-linked-accounts campaign-linked-accounts--empty">
        —
      </Text>
    )
  }
  const shown = rows.slice(0, maxVisible)
  const overflow = rows.length - shown.length
  return (
    <Avatar.Group className="campaign-linked-accounts" size={AVATAR_SIZE}>
      {shown.map((account) => (
        <Tooltip key={account.id} title={account.name || 'Account'}>
          <Avatar
            src={account.logo || undefined}
            style={{ backgroundColor: '#f5f6fa', color: '#030149' }}
          >
            {(account.name || '?').charAt(0).toUpperCase()}
          </Avatar>
        </Tooltip>
      ))}
      {overflow > 0 ? (
        <Avatar style={avatarMaxStyle}>+{overflow}</Avatar>
      ) : null}
    </Avatar.Group>
  )
}

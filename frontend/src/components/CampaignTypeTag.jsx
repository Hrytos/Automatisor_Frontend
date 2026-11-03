import { Tooltip } from 'antd'
import { UserOutlined, TeamOutlined } from '@ant-design/icons'
import {
  CAMPAIGN_TYPE,
  CAMPAIGN_TYPE_TOOLTIP,
  campaignTypeLabel,
  inferCampaignTypeFromAccountCount,
} from '../constants/campaignType.js'

/**
 * Global tag for campaign shape (accounts per project).
 * Pass `type` or `accountCount` (count wins when both provided).
 */
export default function CampaignTypeTag({ type, accountCount, title, className }) {
  const resolvedType =
    accountCount !== undefined && accountCount !== null
      ? inferCampaignTypeFromAccountCount(accountCount)
      : type || CAMPAIGN_TYPE.ONE_TO_ONE
  const label = campaignTypeLabel(resolvedType)
  const tooltip = title ?? CAMPAIGN_TYPE_TOOLTIP[resolvedType] ?? label
  const Icon = resolvedType === CAMPAIGN_TYPE.ONE_TO_MANY ? TeamOutlined : UserOutlined

  const tag = (
    <span className={['campaign-type-tag', className].filter(Boolean).join(' ')}>
      <Icon className="campaign-type-tag__icon" aria-hidden="true" />
      <span className="campaign-type-tag__text">{label}</span>
    </span>
  )

  return <Tooltip title={tooltip}>{tag}</Tooltip>
}

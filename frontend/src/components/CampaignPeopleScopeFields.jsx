import { Select, Tooltip, Typography } from 'antd'
import { LockFilled } from '@ant-design/icons'
import { DEPARTMENTS, SENIORITIES } from '../constants/campaign.js'
import { PLAN_UPGRADE_TOOLTIP } from '../plans/planUpgrade.js'

const { Text } = Typography

function GatedSelect({ label, placeholder, options, disabled, lockedTooltip = PLAN_UPGRADE_TOOLTIP }) {
  return (
    <div className={disabled ? 'plan-gated-field plan-gated-field--locked' : 'plan-gated-field'}>
      <div className="plan-gated-field__label">
        <Text type="secondary">{label}</Text>
        {disabled ? (
          <Tooltip title={lockedTooltip}>
            <span className="plan-upgrade-hint plan-upgrade-hint--icon" aria-hidden="true">
              <LockFilled />
            </span>
          </Tooltip>
        ) : null}
      </div>
      <Select
        mode="multiple"
        disabled={disabled}
        placeholder={placeholder}
        style={{ minWidth: label === 'Department' ? 220 : 260, width: '100%' }}
        options={options}
      />
    </div>
  )
}

/** Campaign People step — scope UI (disabled until paid-tier logic is wired). */
export default function CampaignPeopleScopeFields({
  disabled = true,
  className,
  lockedTooltip = PLAN_UPGRADE_TOOLTIP,
}) {
  return (
    <div className={className} style={{ display: 'flex', flexWrap: 'wrap', gap: 16 }}>
      <GatedSelect
        label="Department"
        placeholder="All departments"
        disabled={disabled}
        lockedTooltip={lockedTooltip}
        options={DEPARTMENTS.map((value) => ({ value, label: value }))}
      />
      <GatedSelect
        label="Seniority"
        placeholder="All seniorities"
        disabled={disabled}
        lockedTooltip={lockedTooltip}
        options={SENIORITIES.map((value) => ({ value, label: value }))}
      />
    </div>
  )
}

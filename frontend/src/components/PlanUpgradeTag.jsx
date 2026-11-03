import { Tooltip } from 'antd'
import { LockFilled } from '@ant-design/icons'
import { PLAN_UPGRADE_TAG_LABEL, PLAN_UPGRADE_TOOLTIP } from '../plans/planUpgrade.js'

/**
 * Plan-gated UI hint — icon (inline labels) or compact tag (select rows).
 * @param {'icon' | 'tag'} variant
 */
export default function PlanUpgradeTag({
  variant = 'icon',
  label = PLAN_UPGRADE_TAG_LABEL,
  title = PLAN_UPGRADE_TOOLTIP,
  className,
}) {
  const classes = [
    'plan-upgrade-hint',
    variant === 'icon' ? 'plan-upgrade-hint--icon' : 'plan-upgrade-hint--tag',
    className,
  ]
    .filter(Boolean)
    .join(' ')

  const hint =
    variant === 'icon' ? (
      <span className={classes} aria-hidden="true">
        <LockFilled />
      </span>
    ) : (
      <span className={classes}>
        <LockFilled className="plan-upgrade-hint__glyph" aria-hidden="true" />
        <span className="plan-upgrade-hint__text">{label}</span>
      </span>
    )

  if (!title) return hint
  return (
    <Tooltip title={title}>
      <span className="plan-upgrade-hint__wrap">{hint}</span>
    </Tooltip>
  )
}

import { useState } from 'react'
import {
  BankOutlined,
  ClockCircleOutlined,
  TeamOutlined,
  ColumnWidthOutlined,
  DeploymentUnitOutlined,
  FilterOutlined,
  RightOutlined,
} from '@ant-design/icons'
import { Typography, Tag, Button } from 'antd'

const { Text } = Typography

const ICON_BY_ID = {
  site_type: BankOutlined,
  size: ColumnWidthOutlined,
  shifts: ClockCircleOutlined,
  labor: TeamOutlined,
  labor_difficulty: TeamOutlined,
  workflow: DeploymentUnitOutlined,
}

const RULE_LABEL = {
  evidence: 'Evidence',
  primary: 'Primary',
  fallback: 'Fallback',
  exclude: 'Exclude',
}

function CardIcon({ cardId }) {
  const id = String(cardId || '').toLowerCase()
  const Icon = ICON_BY_ID[id] || FilterOutlined
  return (
    <div className="icp-criteria-card-icon-wrap">
      <Icon className="icp-criteria-card-icon" aria-hidden />
    </div>
  )
}

function RuleRow({ kind, text }) {
  return (
    <div className={`icp-criteria-rule icp-criteria-rule--${kind}`}>
      <Tag className="icp-criteria-rule-tag" bordered={false}>
        {RULE_LABEL[kind] || kind}
      </Tag>
      <Text className="icp-criteria-rule-text">{text}</Text>
    </div>
  )
}

function rulesLabel(count) {
  if (count === 1) return '1 rule'
  return `${count} rules`
}

function IcpCriteriaCards({ display, sectionLabel = 'Criteria' }) {
  const [expandedId, setExpandedId] = useState(null)

  if (!display?.cards?.length) return null

  const toggleRules = (cardId, ruleCount) => {
    if (ruleCount < 1) return
    setExpandedId((prev) => (prev === cardId ? null : cardId))
  }

  return (
    <div className="icp-criteria-cards-wrap">
      <Text className="icp-criteria-section-label">{sectionLabel}</Text>
      <div className="icp-criteria-cards" role="list">
        {display.cards.map((card) => {
          const ruleCount = card.rules?.length ?? 0
          const expanded = expandedId === card.id
          return (
            <div
              key={card.id}
              role="listitem"
              className={`icp-criteria-card${expanded ? ' icp-criteria-card--expanded' : ''}`}
            >
              <div className="icp-criteria-card-body">
                <div className="icp-criteria-card-meta">
                  <CardIcon cardId={card.id} />
                  <Text className="icp-criteria-card-label">{card.label}</Text>
                </div>
                <Text strong className="icp-criteria-card-value">
                  {card.value}
                </Text>
                {card.detail ? (
                  <Text type="secondary" className="icp-criteria-card-detail">
                    {card.detail}
                  </Text>
                ) : null}
              </div>

              <div className="icp-criteria-card-footer">
                <Text type="secondary" className="icp-criteria-card-rule-count">
                  {rulesLabel(ruleCount)}
                </Text>
                <Button
                  type="text"
                  size="small"
                  className="icp-criteria-view-rules"
                  disabled={ruleCount < 1}
                  aria-expanded={expanded}
                  onClick={() => toggleRules(card.id, ruleCount)}
                >
                  View rules
                  <RightOutlined
                    className={`icp-criteria-view-rules-chevron${expanded ? ' icp-criteria-view-rules-chevron--open' : ''}`}
                  />
                </Button>
              </div>

              <div
                className={`icp-criteria-card-rules-panel${expanded ? ' icp-criteria-card-rules-panel--open' : ''}`}
                aria-hidden={!expanded}
              >
                <div className="icp-criteria-card-rules-panel-inner">
                  {card.rules?.map((rule, idx) => (
                    <RuleRow key={`${card.id}-${rule.kind}-${idx}`} kind={rule.kind} text={rule.text} />
                  ))}
                </div>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export default IcpCriteriaCards
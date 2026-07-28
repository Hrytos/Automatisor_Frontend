import { Card, Timeline, InputNumber, Space, Tooltip, Typography } from 'antd'
import {
  MailOutlined,
  ClockCircleOutlined,
  ReloadOutlined,
  EditOutlined,
  LikeOutlined,
  DislikeOutlined,
} from '@ant-design/icons'
import { brandNavy, brandOrange, accentTintBorder } from './tagStyles.js'

const { Text } = Typography

const iconBadgeStyle = {
  display: 'flex',
  flexShrink: 0,
  alignItems: 'center',
  justifyContent: 'center',
  width: 28,
  height: 28,
  borderRadius: '50%',
}

function MailIcon() {
  return (
    <div style={{ ...iconBadgeStyle, background: brandOrange }}>
      <MailOutlined style={{ color: '#fff', fontSize: 14 }} />
    </div>
  )
}

function WaitIcon() {
  return (
    <div style={{ ...iconBadgeStyle, background: '#fff', marginTop: 24 }}>
      <ClockCircleOutlined style={{ color: brandNavy, fontSize: 16 }} />
    </div>
  )
}

function EmailCard({ subject, body }) {
  return (
    <Card size="small" style={{ width: 420, border: `1px solid ${accentTintBorder}` }}>
      <Space orientation="vertical" size={8} style={{ width: '100%' }}>
        <div>
          <Text type="secondary" style={{ fontSize: 12 }}>
            Subject
          </Text>
          <div>
            <Text strong>{subject}</Text>
          </div>
        </div>
        <div>
          <Text type="secondary" style={{ fontSize: 12 }}>
            Body
          </Text>
          <div style={{ whiteSpace: 'pre-line' }}>
            <Text>{body}</Text>
          </div>
        </div>
      </Space>
      <div style={{ marginTop: 16 }}>
        <Space size={12} style={{ fontSize: 13 }}>
          <Tooltip title="Regenerate">
            <ReloadOutlined />
          </Tooltip>
          <Tooltip title="Edit">
            <EditOutlined />
          </Tooltip>
          <Tooltip title="Helpful">
            <LikeOutlined />
          </Tooltip>
          <Tooltip title="Not helpful">
            <DislikeOutlined />
          </Tooltip>
        </Space>
      </div>
    </Card>
  )
}

function WaitCard({ days, onChange }) {
  return (
    <Card size="small" style={{ width: 420 }}>
      <Space size={6} align="center">
        <Text>Wait</Text>
        <InputNumber min={1} max={30} size="small" value={days} onChange={onChange} style={{ width: 60 }} />
        <Text>business days</Text>
      </Space>
    </Card>
  )
}

function SequenceTimeline({ sequence, onWaitDaysChange }) {
  return (
    <Timeline
      items={sequence.map((node) => ({
        key: node.key,
        icon: node.type === 'email' ? <MailIcon /> : <WaitIcon />,
        content:
          node.type === 'email' ? (
            <EmailCard subject={node.subject} body={node.body} />
          ) : (
            <WaitCard days={node.days} onChange={(value) => onWaitDaysChange(node.key, value)} />
          ),
      }))}
    />
  )
}

export default SequenceTimeline

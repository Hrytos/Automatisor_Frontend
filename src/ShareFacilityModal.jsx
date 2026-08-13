import { useState } from 'react'
import { Modal, Checkbox, Avatar, Button, Typography, Space } from 'antd'
const { Text } = Typography

const FALLBACK_TEAM = [{ name: 'Team member', label: 'T', background: '#fa8c16', color: '#fff' }]

function TeamMemberRow({ member, checked, onToggle }) {
  return (
    <div
      style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 0', cursor: 'pointer' }}
      onClick={onToggle}
    >
      <Checkbox checked={checked} onClick={(e) => e.stopPropagation()} onChange={onToggle} />
      {member.src ? (
        <Avatar src={member.src} />
      ) : (
        <Avatar style={{ backgroundColor: member.background || '#fa8c16', color: member.color || '#fff' }}>
          {member.label}
        </Avatar>
      )}
      <Text>{member.name}</Text>
    </div>
  )
}

function ShareFacilityModal({ open, onClose }) {
  const [selected, setSelected] = useState([])

  const toggle = (name) => {
    setSelected((prev) => (prev.includes(name) ? prev.filter((n) => n !== name) : [...prev, name]))
  }

  const handleClose = () => {
    onClose()
    setSelected([])
  }

  return (
    <Modal
      title="Share facility with your team"
      open={open}
      onCancel={handleClose}
      footer={[
        <Button key="share" type="primary" block disabled={!selected.length} onClick={handleClose}>
          Share Facility
        </Button>,
      ]}
    >
      <Space orientation="vertical" size={0} style={{ width: '100%' }}>
        {FALLBACK_TEAM.map((member, i) => (
          <TeamMemberRow
            key={i}
            member={member}
            checked={selected.includes(member.name)}
            onToggle={() => toggle(member.name)}
          />
        ))}
      </Space>
    </Modal>
  )
}

export default ShareFacilityModal

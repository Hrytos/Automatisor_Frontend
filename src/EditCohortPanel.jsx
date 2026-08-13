import { useState } from 'react'
import { Input, Tag, Avatar, Button, Space, Typography } from 'antd'
import { CloseOutlined, PlusOutlined, UserAddOutlined } from '@ant-design/icons'
import Drawer from './AppDrawer.jsx'
import { primaryTagStyle, brandNavy } from './tagStyles.js'

const { Text } = Typography

const addTagStyle = {
  background: 'transparent',
  border: '1px dashed #d9d9d9',
  color: 'rgba(0, 0, 0, 0.65)',
  borderRadius: 999,
  padding: '2px 12px',
  cursor: 'pointer',
}

function TeamRow({ member, isOwner, onMakeOwner, onRemove }) {
  return (
    <div className="team-row" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 0' }}>
      {member.src ? (
        <Avatar src={member.src} />
      ) : (
        <Avatar style={{ backgroundColor: member.background || '#fa8c16', color: member.color || '#fff' }}>
          {member.label}
        </Avatar>
      )}
      <Text style={{ flex: 1 }}>{member.name}</Text>
      {isOwner ? (
        <Tag style={primaryTagStyle}>Owner</Tag>
      ) : (
        <Text
          className="make-owner-trigger"
          style={{ fontSize: 12, color: brandNavy, cursor: 'pointer' }}
          onClick={onMakeOwner}
        >
          Make Owner
        </Text>
      )}
      <Button type="text" size="small" icon={<CloseOutlined />} onClick={onRemove} />
    </div>
  )
}

function EditCohortPanel({ open, onClose, campaign }) {
  const initial = campaign || { name: '', tags: [], team: [] }
  const [name, setName] = useState(initial.name)
  const [tags, setTags] = useState(initial.tags || [])
  const [team, setTeam] = useState(initial.team?.length ? initial.team : [])
  const [ownerName, setOwnerName] = useState(initial.team?.[0]?.name || '')

  const [addingTag, setAddingTag] = useState(false)
  const [tagInput, setTagInput] = useState('')

  const [addingMember, setAddingMember] = useState(false)
  const [memberInput, setMemberInput] = useState('')

  const removeTag = (tag) => setTags((prev) => prev.filter((t) => t !== tag))

  const confirmAddTag = () => {
    const value = tagInput.trim()
    if (value && !tags.includes(value)) setTags((prev) => [...prev, value])
    setTagInput('')
    setAddingTag(false)
  }

  const removeMember = (index) => setTeam((prev) => prev.filter((_, i) => i !== index))

  const confirmAddMember = () => {
    const value = memberInput.trim()
    if (value) {
      const initials = value
        .split(' ')
        .map((part) => part[0])
        .filter(Boolean)
        .slice(0, 2)
        .join('')
        .toUpperCase()
      setTeam((prev) => [...prev, { name: value, label: initials }])
    }
    setMemberInput('')
    setAddingMember(false)
  }

  return (
    <Drawer title="Edit Cohort" open={open} onClose={onClose} size={420}>
      <Space orientation="vertical" size={24} style={{ width: '100%' }}>
        <div>
          <Text strong style={{ display: 'block', marginBottom: 8 }}>
            Name
          </Text>
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        

        <div>
          <Text strong style={{ display: 'block', marginBottom: 8 }}>
            Tags
          </Text>
          <Space size={[8, 8]} wrap>
            {tags.map((tag) => (
              <Tag key={tag} style={primaryTagStyle} closable onClose={() => removeTag(tag)}>
                {tag}
              </Tag>
            ))}
            {addingTag ? (
              <Input
                autoFocus
                size="small"
                style={{ width: 100 }}
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onBlur={confirmAddTag}
                onPressEnter={confirmAddTag}
              />
            ) : (
              <Tag style={addTagStyle} icon={<PlusOutlined />} onClick={() => setAddingTag(true)}>
                Add Tag
              </Tag>
            )}
          </Space>
        </div>

        <div>
          <Text strong style={{ display: 'block', marginBottom: 8 }}>
            Team
          </Text>
          <Space orientation="vertical" size={0} style={{ width: '100%' }}>
            {team.map((member, i) => (
              <TeamRow
                key={i}
                member={member}
                isOwner={member.name === ownerName}
                onMakeOwner={() => setOwnerName(member.name)}
                onRemove={() => removeMember(i)}
              />
            ))}
          </Space>
          {addingMember ? (
            <Input
              autoFocus
              placeholder="Full name"
              style={{ marginTop: 8 }}
              value={memberInput}
              onChange={(e) => setMemberInput(e.target.value)}
              onBlur={confirmAddMember}
              onPressEnter={confirmAddMember}
            />
          ) : (
            <Button
              type="dashed"
              icon={<UserAddOutlined />}
              onClick={() => setAddingMember(true)}
              style={{ marginTop: 8, width: '100%' }}
            >
              Add team member
            </Button>
          )}
        </div>
      </Space>
    </Drawer>
  )
}

export default EditCohortPanel

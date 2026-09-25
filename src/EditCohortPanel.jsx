import { useEffect, useRef, useState } from 'react'
import { Input, Tag, Avatar, Button, Space, Typography, message } from 'antd'
import { CloseOutlined, PlusOutlined, UserAddOutlined } from '@ant-design/icons'
import Drawer from './AppDrawer.jsx'
import {
  primaryTagStyle,
  brandNavy,
  brandOrange,
  accentTint,
  accentTintBorder,
  borderGray,
} from './tagStyles.js'
import { getTeamMembersForTeam } from './api/campaigns.js'
import { updateCohortName } from './api/projects.js'
import { isSuperAdmin } from './lib/superAdmin.js'

const { Text } = Typography

const sectionTitleStyle = { fontSize: 13, fontWeight: 600, color: 'rgba(0, 0, 0, 0.88)', letterSpacing: 0.2 }
const sectionHintStyle = { fontSize: 12, color: 'rgba(0, 0, 0, 0.45)', display: 'block', marginTop: 6 }

const addTagStyle = {
  background: '#fff',
  border: `1px dashed ${borderGray}`,
  color: 'rgba(0, 0, 0, 0.55)',
  borderRadius: 999,
  padding: '4px 14px',
  cursor: 'pointer',
  margin: 0,
}

const ownerTagStyle = {
  ...primaryTagStyle,
  background: '#EDE7FF',
  color: brandNavy,
  fontWeight: 600,
  fontSize: 11,
  margin: 0,
}

function Section({ title, hint, children }) {
  return (
    <section
      style={{
        background: accentTint,
        border: `1px solid ${accentTintBorder}`,
        borderRadius: 12,
        padding: '16px 18px',
      }}
    >
      <Text style={{ ...sectionTitleStyle, display: 'block', marginBottom: hint ? 4 : 12 }}>{title}</Text>
      {hint ? <Text style={{ ...sectionHintStyle, marginBottom: 12 }}>{hint}</Text> : null}
      {children}
    </section>
  )
}

function visibleTeamMembers(team) {
  return (team || []).filter((member) => !member.userId || !isSuperAdmin(member.userId))
}

function TeamRow({ member, isOwner, onMakeOwner, onRemove, canRemove }) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '10px 12px',
        borderRadius: 10,
        background: '#fff',
        border: `1px solid ${borderGray}`,
      }}
    >
      {member.src ? (
        <Avatar size={40} src={member.src} />
      ) : (
        <Avatar
          size={40}
          style={{
            backgroundColor: member.background || brandOrange,
            color: member.color || '#fff',
            fontWeight: 600,
          }}
        >
          {member.label}
        </Avatar>
      )}
      <div style={{ flex: 1, minWidth: 0 }}>
        <Text strong style={{ display: 'block', lineHeight: 1.3 }}>
          {member.name}
        </Text>
        {!isOwner ? (
          <Text
            style={{ fontSize: 12, color: brandNavy, cursor: 'pointer' }}
            onClick={onMakeOwner}
          >
            Make owner
          </Text>
        ) : (
          <Text type="secondary" style={{ fontSize: 12 }}>
            Campaign owner
          </Text>
        )}
      </div>
      {isOwner ? (
        <Tag style={ownerTagStyle}>Owner</Tag>
      ) : null}
      {canRemove ? (
        <Button
          type="text"
          size="small"
          icon={<CloseOutlined style={{ fontSize: 12, color: 'rgba(0,0,0,0.35)' }} />}
          onClick={onRemove}
          aria-label={`Remove ${member.name}`}
        />
      ) : null}
    </div>
  )
}

function EditCohortPanel({ open, onClose, campaign, projectId: projectIdProp, onSaved }) {
  const projectId = projectIdProp ?? campaign?.projectId
  const teamId = campaign?.teamId
  const savedNameRef = useRef('')
  const cohortSeedRef = useRef(null)
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [tags, setTags] = useState([])
  const [team, setTeam] = useState([])
  const [ownerName, setOwnerName] = useState('')
  const [teamLoading, setTeamLoading] = useState(false)

  const [addingTag, setAddingTag] = useState(false)
  const [tagInput, setTagInput] = useState('')

  const [addingMember, setAddingMember] = useState(false)
  const [memberInput, setMemberInput] = useState('')

  // Seed form once per open / cohort — not on every campaign snapshot refresh (builder polling).
  useEffect(() => {
    if (!open) {
      cohortSeedRef.current = null
      return
    }
    const seedKey = String(projectId || '')
    if (cohortSeedRef.current === seedKey) return
    cohortSeedRef.current = seedKey

    const initialName = campaign?.name || ''
    savedNameRef.current = initialName
    setName(initialName)
    setTags(campaign?.tags || [])
    setAddingTag(false)
    setTagInput('')
    setAddingMember(false)
    setMemberInput('')
    // eslint-disable-next-line react-hooks/exhaustive-deps -- seed once per open/cohort; campaign poll must not reset edits
  }, [open, projectId])

  useEffect(() => {
    if (!open) return

    let cancelled = false
    setTeamLoading(true)
    const loadTeam = async () => {
      try {
        if (teamId) {
          const { team: freshTeam } = await getTeamMembersForTeam(teamId)
          if (cancelled) return
          const visible = visibleTeamMembers(freshTeam)
          setTeam(visible)
          setOwnerName(visible[0]?.name || '')
          return
        }
        const fallback = visibleTeamMembers(campaign?.team?.length ? campaign.team : [])
        if (!cancelled) {
          setTeam(fallback)
          setOwnerName(fallback[0]?.name || '')
        }
      } catch (err) {
        console.error('Failed to load team members', err)
        const fallback = visibleTeamMembers(campaign?.team?.length ? campaign.team : [])
        if (!cancelled) {
          setTeam(fallback)
          setOwnerName(fallback[0]?.name || '')
        }
      } finally {
        if (!cancelled) setTeamLoading(false)
      }
    }
    loadTeam()
    return () => {
      cancelled = true
    }
  }, [open, teamId, campaign?.team])

  const saveNameIfChanged = async () => {
    const trimmed = name.trim()
    if (!projectId || !trimmed || trimmed === savedNameRef.current) return
    setSaving(true)
    try {
      const updated = await updateCohortName(projectId, trimmed)
      savedNameRef.current = trimmed
      onSaved?.(updated)
      message.success('Campaign name updated')
    } catch (err) {
      message.error(err.message || 'Failed to update campaign name')
      throw err
    } finally {
      setSaving(false)
    }
  }

  const handleClose = async () => {
    try {
      await saveNameIfChanged()
    } catch {
      return
    }
    onClose()
  }

  const removeTag = (tag) => setTags((prev) => prev.filter((t) => t !== tag))

  const confirmAddTag = () => {
    const value = tagInput.trim()
    if (value && !tags.includes(value)) setTags((prev) => [...prev, value])
    setTagInput('')
    setAddingTag(false)
  }

  const removeMember = (index) => {
    setTeam((prev) => {
      const next = prev.filter((_, i) => i !== index)
      if (prev[index]?.name === ownerName) setOwnerName(next[0]?.name || '')
      return next
    })
  }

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
      setTeam((prev) => [...prev, { name: value, label: initials, background: brandOrange, color: '#fff' }])
      if (!ownerName) setOwnerName(value)
    }
    setMemberInput('')
    setAddingMember(false)
  }

  return (
    <Drawer
      title="Edit Campaign"
      open={open}
      onClose={handleClose}
      size={440}
      styles={{ body: { padding: '20px 24px 28px', background: '#F7F8FC' } }}
    >
      <Space orientation="vertical" size={16} style={{ width: '100%' }}>
        <Section title="Name" hint="Saved automatically when you leave this panel.">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => saveNameIfChanged().catch(() => {})}
            disabled={saving || !projectId}
            placeholder="Enter campaign name"
            size="large"
            style={{ borderRadius: 10 }}
          />
        </Section>

        <Section title="Tags" hint="Organize campaigns with labels your team can scan quickly.">
          <Space size={[8, 8]} wrap style={{ width: '100%' }}>
            {tags.map((tag) => (
              <Tag key={tag} style={primaryTagStyle} closable onClose={() => removeTag(tag)}>
                {tag}
              </Tag>
            ))}
            {addingTag ? (
              <Input
                autoFocus
                size="small"
                style={{ width: 120, borderRadius: 999 }}
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onBlur={confirmAddTag}
                onPressEnter={confirmAddTag}
                placeholder="Tag name"
              />
            ) : (
              <Tag style={addTagStyle} icon={<PlusOutlined />} onClick={() => setAddingTag(true)}>
                Add tag
              </Tag>
            )}
          </Space>
        </Section>

        <Section title="Team" hint="People who can collaborate on this campaign.">
          <Space orientation="vertical" size={10} style={{ width: '100%' }}>
            {teamLoading ? (
              <Text type="secondary" style={{ fontSize: 13 }}>
                Loading team…
              </Text>
            ) : team.length ? (
              team.map((member, i) => (
                <TeamRow
                  key={member.userId || member.name || i}
                  member={member}
                  isOwner={member.name === ownerName}
                  onMakeOwner={() => setOwnerName(member.name)}
                  onRemove={() => removeMember(i)}
                  canRemove={member.name !== ownerName}
                />
              ))
            ) : (
              <div
                style={{
                  padding: '20px 16px',
                  textAlign: 'center',
                  borderRadius: 10,
                  background: '#fff',
                  border: `1px dashed ${borderGray}`,
                }}
              >
                <Text type="secondary" style={{ fontSize: 13 }}>
                  No team members yet
                </Text>
              </div>
            )}
          </Space>
          {addingMember ? (
            <Input
              autoFocus
              placeholder="Full name"
              style={{ marginTop: 12, borderRadius: 10 }}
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
              style={{
                marginTop: 12,
                width: '100%',
                height: 42,
                borderRadius: 10,
                borderColor: borderGray,
                color: 'rgba(0, 0, 0, 0.65)',
              }}
            >
              Add team member
            </Button>
          )}
        </Section>
      </Space>
    </Drawer>
  )
}

export default EditCohortPanel

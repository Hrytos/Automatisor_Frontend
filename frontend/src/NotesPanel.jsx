import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Input, Button, Space, Tooltip, Typography, Spin, Alert, Modal } from 'antd'
import {
  BoldOutlined,
  ItalicOutlined,
  UnderlineOutlined,
  UnorderedListOutlined,
  OrderedListOutlined,
  PlusOutlined,
  ClockCircleOutlined,
  ArrowUpOutlined,
  ArrowDownOutlined,
  DeleteOutlined,
} from '@ant-design/icons'
import { borderGray, accentTint, brandNavy } from './tagStyles.js'
import { listNotes, createNote, updateNote, deleteNote } from './api/notes.js'

const { TextArea } = Input
const { Text, Title } = Typography

const FORMAT_WRAPPERS = {
  bold: { prefix: '**', suffix: '**' },
  italic: { prefix: '_', suffix: '_' },
  underline: { prefix: '<u>', suffix: '</u>' },
}

function formatDate(isoString) {
  if (!isoString) return ''
  return new Date(isoString).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

function truncate(text, max) {
  if (!text) return ''
  return text.length > max ? `${text.slice(0, max)}...` : text
}

function NoteCard({ note, active, onClick }) {
  return (
    <div
      onClick={onClick}
      style={{
        border: `1px solid ${borderGray}`,
        borderLeft: active ? `3px solid ${brandNavy}` : `1px solid ${borderGray}`,
        borderRadius: 8,
        padding: 12,
        cursor: 'pointer',
        background: active ? accentTint : '#fff',
      }}
    >
      <Text strong style={{ display: 'block' }}>
        {note.title || 'Untitled note'}
      </Text>
      <Text type="secondary" style={{ fontSize: 12, display: 'block', margin: '2px 0 6px' }}>
        {formatDate(note.date)}
      </Text>
      <Text type="secondary" style={{ fontSize: 13 }}>
        {truncate(note.text, 200) || 'No content yet'}
      </Text>
    </div>
  )
}

function NotesPanel({ accountId }) {
  const textAreaRef = useRef(null)
  const saveTimer = useRef(null)

  const [notes, setNotes] = useState([])
  const [selectedKey, setSelectedKey] = useState(null)
  const [sortDesc, setSortDesc] = useState(true)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  useEffect(() => {
    listNotes(accountId)
      .then((fetched) => {
        setNotes(fetched)
        if (fetched.length) setSelectedKey(fetched[0].key)
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false))
  }, [accountId])

  const sortedNotes = useMemo(() => {
    const sign = sortDesc ? -1 : 1
    return [...notes].sort((a, b) => sign * (new Date(a.date) - new Date(b.date)))
  }, [notes, sortDesc])

  const selectedNote = notes.find((n) => n.key === selectedKey) || null

  const patchSelectedNote = useCallback(
    (patch) => {
      setNotes((prev) => prev.map((n) => (n.key === selectedKey ? { ...n, ...patch } : n)))
      clearTimeout(saveTimer.current)
      saveTimer.current = setTimeout(() => {
        updateNote(accountId, selectedKey, patch).catch((err) => console.error('Failed to save note', err))
      }, 800)
    },
    [accountId, selectedKey],
  )

  const applyFormat = (type) => {
    const el = textAreaRef.current?.resizableTextArea?.textArea
    if (!el || !selectedNote) return
    const { selectionStart, selectionEnd } = el
    const { prefix, suffix } = FORMAT_WRAPPERS[type]
    const text = selectedNote.text || ''
    const selected = text.slice(selectionStart, selectionEnd)
    const next = text.slice(0, selectionStart) + prefix + selected + suffix + text.slice(selectionEnd)
    patchSelectedNote({ text: next })
    requestAnimationFrame(() => {
      el.focus()
      const cursor = selectionStart + prefix.length + selected.length + suffix.length
      el.setSelectionRange(cursor, cursor)
    })
  }

  const insertListPrefix = (marker) => {
    const el = textAreaRef.current?.resizableTextArea?.textArea
    if (!el || !selectedNote) return
    const { selectionStart } = el
    const text = selectedNote.text || ''
    const lineStart = text.lastIndexOf('\n', selectionStart - 1) + 1
    const next = text.slice(0, lineStart) + marker + text.slice(lineStart)
    patchSelectedNote({ text: next })
    requestAnimationFrame(() => {
      el.focus()
      const cursor = selectionStart + marker.length
      el.setSelectionRange(cursor, cursor)
    })
  }

  const handleAddNote = async () => {
    try {
      const created = await createNote(accountId, { title: 'Untitled note', text: '' })
      setNotes((prev) => [created, ...prev])
      setSelectedKey(created.key)
    } catch (err) {
      console.error('Failed to create note', err)
    }
  }

  const handleDeleteNote = () => {
    if (!selectedNote) return
    Modal.confirm({
      title: 'Do you really want to delete this note?',
      okText: 'Yes',
      cancelText: 'No',
      onOk: async () => {
        try {
          await deleteNote(accountId, selectedNote.key)
          setNotes((prev) => {
            const remaining = prev.filter((n) => n.key !== selectedNote.key)
            setSelectedKey(remaining[0]?.key ?? null)
            return remaining
          })
        } catch (err) {
          console.error('Failed to delete note', err)
        }
      },
    })
  }

  if (loading) return <Spin />
  if (error) return <Alert type="error" title={error} />

  return (
    <div style={{ display: 'flex', height: '100%' }}>
      <div style={{ width: '30%', paddingRight: 16, borderRight: `1px solid ${borderGray}` }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
          <Title level={5} style={{ margin: 0 }}>
            Notes
          </Title>
          <Space size={12} style={{ fontSize: 16 }}>
            <Tooltip title="Add note">
              <PlusOutlined style={{ cursor: 'pointer' }} onClick={handleAddNote} />
            </Tooltip>
            <Tooltip title="Sort by recent">
              <span style={{ cursor: 'pointer' }} onClick={() => setSortDesc((prev) => !prev)}>
                <ClockCircleOutlined />
                {sortDesc ? <ArrowDownOutlined style={{ fontSize: 11, marginLeft: 2 }} /> : <ArrowUpOutlined style={{ fontSize: 11, marginLeft: 2 }} />}
              </span>
            </Tooltip>
          </Space>
        </div>
        <Space orientation="vertical" size={10} style={{ width: '100%' }}>
          {sortedNotes.length ? (
            sortedNotes.map((note) => (
              <NoteCard
                key={note.key}
                note={note}
                active={note.key === selectedKey}
                onClick={() => setSelectedKey(note.key)}
              />
            ))
          ) : (
            <Text type="secondary">No notes yet</Text>
          )}
        </Space>
      </div>

      <div style={{ width: '70%', paddingLeft: 24 }}>
        {selectedNote ? (
          <div style={{ position: 'relative' }}>
            <Tooltip title="Delete note">
              <Button
                icon={<DeleteOutlined />}
                danger
                style={{ position: 'absolute', top: 0, right: 0 }}
                onClick={handleDeleteNote}
              />
            </Tooltip>
            <Input
              value={selectedNote.title}
              onChange={(e) => patchSelectedNote({ title: e.target.value })}
              placeholder="Note title"
              variant="borderless"
              style={{ fontSize: 20, fontWeight: 600, padding: 0, maxWidth: 'calc(100% - 48px)' }}
            />
            <Text type="secondary" style={{ display: 'block', marginBottom: 16 }}>
              {formatDate(selectedNote.date)}
            </Text>

            <Space size={4} style={{ marginBottom: 8 }}>
              <Tooltip title="Bold">
                <Button icon={<BoldOutlined />} onClick={() => applyFormat('bold')} />
              </Tooltip>
              <Tooltip title="Italic">
                <Button icon={<ItalicOutlined />} onClick={() => applyFormat('italic')} />
              </Tooltip>
              <Tooltip title="Underline">
                <Button icon={<UnderlineOutlined />} onClick={() => applyFormat('underline')} />
              </Tooltip>
              <Tooltip title="Bullet list">
                <Button icon={<UnorderedListOutlined />} onClick={() => insertListPrefix('- ')} />
              </Tooltip>
              <Tooltip title="Numbered list">
                <Button icon={<OrderedListOutlined />} onClick={() => insertListPrefix('1. ')} />
              </Tooltip>
            </Space>
            <TextArea
              ref={textAreaRef}
              value={selectedNote.text}
              onChange={(e) => patchSelectedNote({ text: e.target.value })}
              placeholder="Add notes"
              autoSize={{ minRows: 14, maxRows: 24 }}
            />
          </div>
        ) : (
          <Text type="secondary">Select a note or create a new one</Text>
        )}
      </div>
    </div>
  )
}

export default NotesPanel

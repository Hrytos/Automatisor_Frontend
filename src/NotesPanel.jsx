import { useRef, useState, useEffect, useCallback } from 'react'
import { Input, Button, Space, Tooltip, Divider, Avatar, Typography, Spin, Alert } from 'antd'
import {
  BoldOutlined,
  ItalicOutlined,
  UnderlineOutlined,
  UnorderedListOutlined,
  OrderedListOutlined,
  SendOutlined,
} from '@ant-design/icons'
import { getAccountNote, updateAccountNote, listComments, addComment } from './api/notes.js'

const { TextArea } = Input
const { Text } = Typography

const FORMAT_WRAPPERS = {
  bold: { prefix: '**', suffix: '**' },
  italic: { prefix: '_', suffix: '_' },
  underline: { prefix: '<u>', suffix: '</u>' },
}

function formatTimestamp(isoString) {
  if (!isoString) return ''
  const d = new Date(isoString)
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

function NotesPanel({ accountId }) {
  const textAreaRef = useRef(null)
  const saveTimer = useRef(null)

  const [note, setNote] = useState('')
  const [comments, setComments] = useState([])
  const [newComment, setNewComment] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  useEffect(() => {
    Promise.all([getAccountNote(accountId), listComments(accountId)])
      .then(([fetchedNote, fetchedComments]) => {
        setNote(fetchedNote)
        setComments(fetchedComments)
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false))
  }, [accountId])

  const handleNoteChange = useCallback(
    (value) => {
      setNote(value)
      clearTimeout(saveTimer.current)
      saveTimer.current = setTimeout(() => {
        updateAccountNote(accountId, value).catch((err) => console.error('Failed to save note', err))
      }, 800)
    },
    [accountId],
  )

  const applyFormat = (type) => {
    const el = textAreaRef.current?.resizableTextArea?.textArea
    if (!el) return
    const { selectionStart, selectionEnd } = el
    const { prefix, suffix } = FORMAT_WRAPPERS[type]
    const selected = note.slice(selectionStart, selectionEnd)
    const next = note.slice(0, selectionStart) + prefix + selected + suffix + note.slice(selectionEnd)
    handleNoteChange(next)
    requestAnimationFrame(() => {
      el.focus()
      const cursor = selectionStart + prefix.length + selected.length + suffix.length
      el.setSelectionRange(cursor, cursor)
    })
  }

  const insertListPrefix = (marker) => {
    const el = textAreaRef.current?.resizableTextArea?.textArea
    if (!el) return
    const { selectionStart } = el
    const lineStart = note.lastIndexOf('\n', selectionStart - 1) + 1
    const next = note.slice(0, lineStart) + marker + note.slice(lineStart)
    handleNoteChange(next)
    requestAnimationFrame(() => {
      el.focus()
      const cursor = selectionStart + marker.length
      el.setSelectionRange(cursor, cursor)
    })
  }

  const handleAddComment = async () => {
    if (!newComment.trim()) return
    try {
      const saved = await addComment(accountId, 'You', newComment.trim())
      setComments((prev) => [...prev, saved])
      setNewComment('')
    } catch (err) {
      console.error('Failed to add comment', err)
    }
  }

  if (loading) return <Spin />
  if (error) return <Alert type="error" message={error} />

  return (
    <Space orientation="vertical" size={24} style={{ width: '100%' }}>
      <div>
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
          value={note}
          onChange={(e) => handleNoteChange(e.target.value)}
          placeholder="Add notes"
          autoSize={{ minRows: 12, maxRows: 20 }}
        />
      </div>

      <Divider style={{ margin: 0 }} />

      <div>
        <Text strong style={{ display: 'block', marginBottom: 12 }}>
          Comments
        </Text>
        <Space orientation="vertical" size={16} style={{ width: '100%' }}>
          {comments.map((comment) => (
            <Space key={comment.key} align="start" size={8}>
              <Avatar size="small">{comment.author.charAt(0)}</Avatar>
              <div>
                <Space size={8}>
                  <Text strong>{comment.author}</Text>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {formatTimestamp(comment.timestamp)}
                  </Text>
                </Space>
                <div>{comment.text}</div>
              </div>
            </Space>
          ))}
        </Space>

        <Space.Compact style={{ width: '100%', marginTop: 16 }}>
          <Input
            value={newComment}
            onChange={(e) => setNewComment(e.target.value)}
            onPressEnter={handleAddComment}
            placeholder="Add a comment"
          />
          <Button type="primary" icon={<SendOutlined />} onClick={handleAddComment}>
            Send
          </Button>
        </Space.Compact>
      </div>
    </Space>
  )
}

export default NotesPanel

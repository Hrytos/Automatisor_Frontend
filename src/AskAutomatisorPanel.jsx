import { useEffect, useRef, useState } from 'react'
import { Input, Button, Space, Typography, Divider, Spin, Alert, Tooltip } from 'antd'
import Drawer from './AppDrawer.jsx'
import {
  LikeOutlined,
  DislikeOutlined,
  SendOutlined,
  HistoryOutlined,
  PlusCircleOutlined,
  SnippetsOutlined,
} from '@ant-design/icons'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { openAskSession, sendAskMessage } from './services/askAutomatisorChat.js'
import { chatBubbleTint, borderGray, brandNavy } from './tagStyles.js'

const { Text } = Typography
const { TextArea } = Input

// Module-level guard so React StrictMode double-mount cannot seed the same session twice.
const seededSessionKeys = new Set()

function sessionSeedKey(accountId, contextScope, signalKey) {
  return `${accountId}|${contextScope}|${signalKey}`
}
function AssistantBubble({ content }) {
  return (
    <div>
      <Text
        style={{
          fontSize: 11,
          fontWeight: 600,
          letterSpacing: 1,
          color: 'rgba(0,0,0,0.4)',
          textTransform: 'uppercase',
          display: 'block',
          marginBottom: 6,
        }}
      >
        Automatisor
      </Text>
      <div style={{ background: '#f5f6f8', borderRadius: 12, padding: '14px 18px' }}>
        <div className="ask-automatisor-md">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
        </div>
      </div>
      <Space size={12} style={{ marginTop: 8, fontSize: 15, color: 'rgba(0,0,0,0.35)' }}>
        <LikeOutlined style={{ cursor: 'pointer' }} />
        <DislikeOutlined style={{ cursor: 'pointer' }} />
      </Space>
    </div>
  )
}

function UserBubble({ content }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
      <div
        style={{
          background: chatBubbleTint,
          borderRadius: 12,
          padding: '10px 16px',
          maxWidth: '80%',
        }}
      >
        <Text>{content}</Text>
      </div>
    </div>
  )
}

/**
 * AskAutomatisorPanel
 *
 * Required props for live chat (all four must be provided together):
 *   accountId       — ABM account UUID
 *   contextScope    — 'account' | 'oconomowoc' | 'indianapolis'
 *   signalKey       — signal row key (string) or 'fitment' / messaging keys
 *   signalMeta      — { signal, description } for system prompt focus
 *
 * Optional:
 *   initialQuestion — auto-sent once when the session has no history yet
 *   header / decision — layout above the chat thread
 */
function AskAutomatisorPanel({
  open,
  onClose,
  accountId,
  contextScope,
  signalKey,
  signalMeta,
  initialQuestion,
  header,
  decision,
  titleSuffix,
  showChatControls,
}) {
  const [messages, setMessages] = useState([])
  const [sessionId, setSessionId] = useState(null)
  const [question, setQuestion] = useState('')
  const [loading, setLoading] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState(null)
  const bottomRef = useRef(null)
  const loadingRef = useRef(false)
  const signalMetaRef = useRef(signalMeta)
  signalMetaRef.current = signalMeta

  const hasLiveChat = !!(accountId && contextScope && signalKey)

  // Open session, load history, and seed the first question when history is empty.
  // loadingRef guards concurrent open within one mount; seededSessionKeys guards
  // StrictMode double-mount so the same session is not seeded twice.
  useEffect(() => {
    if (!open || !hasLiveChat) return
    if (loadingRef.current) return
    loadingRef.current = true
    setLoading(true)
    setError(null)

    openAskSession({ accountId, contextScope, signalKey })
      .then(async ({ sessionId: sid, messages: msgs }) => {
        setSessionId(sid)
        setMessages(msgs)
        setLoading(false)
        loadingRef.current = false

        const seed = typeof initialQuestion === 'string' ? initialQuestion.trim() : ''
        if (!seed || msgs.length > 0) return

        const seedKey = sessionSeedKey(accountId, contextScope, signalKey)
        if (seededSessionKeys.has(seedKey)) return
        seededSessionKeys.add(seedKey)

        setSending(true)
        setMessages([{ role: 'user', content: seed }])
        try {
          const { messages: updated } = await sendAskMessage({
            sessionId: sid,
            accountId,
            contextScope,
            signalKey,
            signalMeta: signalMetaRef.current,
            userText: seed,
          })
          setMessages(updated)
        } catch (err) {
          seededSessionKeys.delete(seedKey)
          setError(err.message)
          setMessages([])
        } finally {
          setSending(false)
        }
      })
      .catch((err) => {
        setError(err.message)
        setLoading(false)
        loadingRef.current = false
      })
  }, [open, accountId, contextScope, signalKey, hasLiveChat, initialQuestion])

  useEffect(() => {
    if (bottomRef.current) {
      bottomRef.current.scrollIntoView({ behavior: 'smooth' })
    }
  }, [messages, sending])

  const sendQuestion = async () => {
    const text = question.trim()
    if (!text || sending) return
    setQuestion('')

    if (!hasLiveChat || !sessionId) {
      setError(sessionId === null ? 'Session failed to load. Close and reopen to retry.' : null)
      setQuestion(text)
      return
    }

    setSending(true)
    setError(null)
    setMessages((prev) => [...prev, { role: 'user', content: text }])

    try {
      const { messages: updated } = await sendAskMessage({
        sessionId,
        accountId,
        contextScope,
        signalKey,
        signalMeta,
        userText: text,
      })
      setMessages(updated)
    } catch (err) {
      setError(err.message)
      setMessages((prev) => prev.slice(0, -1))
      setQuestion(text)
    } finally {
      setSending(false)
    }
  }

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      sendQuestion()
    }
  }

  return (
    <Drawer
      title={
        <Text style={{ fontWeight: 600, color: brandNavy }}>
          {titleSuffix ? `Ask Automatisor: ${titleSuffix}` : 'Ask Automatisor'}
        </Text>
      }
      open={open}
      onClose={onClose}
      size="70%"
      destroyOnClose={false}
    >
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        {header && <div>{header}</div>}
        {decision && <div style={{ marginTop: 12 }}>{decision}</div>}

        {(header || decision) && (
          <Divider style={{ margin: '16px 0', borderColor: borderGray }} />
        )}

        <div style={{ display: 'flex', gap: 16, fontSize: 16, color: 'rgba(0,0,0,0.55)', marginBottom: 12 }}>
          <Tooltip title="Save to Notes">
            <SnippetsOutlined style={{ cursor: 'pointer' }} />
          </Tooltip>
          {showChatControls && (
            <>
              <Tooltip title="History">
                <HistoryOutlined style={{ cursor: 'pointer' }} />
              </Tooltip>
              <Tooltip title="New Chat">
                <PlusCircleOutlined style={{ cursor: 'pointer' }} />
              </Tooltip>
            </>
          )}
        </div>

        <div style={{ flex: 1, overflowY: 'auto', paddingRight: 4 }}>
          {loading && (
            <div style={{ textAlign: 'center', padding: 32 }}>
              <Spin />
            </div>
          )}

          {!loading && messages.length === 0 && !sending && (
            <Text type="secondary" style={{ fontSize: 13 }}>
              Ask a question about this signal or account context to get started.
            </Text>
          )}

          {!loading && (
            <Space orientation="vertical" size={20} style={{ width: '100%' }}>
              {messages.map((msg, i) =>
                msg.role === 'assistant' ? (
                  <AssistantBubble key={i} content={msg.content} />
                ) : msg.role === 'user' ? (
                  <UserBubble key={i} content={msg.content} />
                ) : null,
              )}

              {sending && (
                <div>
                  <Text
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      letterSpacing: 1,
                      color: 'rgba(0,0,0,0.4)',
                      textTransform: 'uppercase',
                      display: 'block',
                      marginBottom: 6,
                    }}
                  >
                    Automatisor
                  </Text>
                  <div style={{ background: '#f5f6f8', borderRadius: 12, padding: '14px 18px' }}>
                    <Spin size="small" />
                  </div>
                </div>
              )}

              <div ref={bottomRef} />
            </Space>
          )}

          {error && (
            <Alert
              type="error"
              title={error}
              style={{ marginTop: 12 }}
              closable
              onClose={() => setError(null)}
            />
          )}
        </div>

        <div
          style={{
            display: 'flex',
            gap: 8,
            paddingTop: 16,
            marginTop: 16,
            borderTop: `1px solid ${borderGray}`,
          }}
        >
          <TextArea
            placeholder="Ask about this signal or context…"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={handleKeyDown}
            autoSize={{ minRows: 1, maxRows: 6 }}
            disabled={sending}
          />
          <Button
            type="primary"
            icon={<SendOutlined />}
            onClick={sendQuestion}
            loading={sending}
            disabled={!question.trim()}
          >
            Send
          </Button>
        </div>
      </div>
    </Drawer>
  )
}

export default AskAutomatisorPanel

import { useEffect, useRef, useState } from 'react'
import { Input, Button, Space, Typography, Divider, Drawer, Spin, Alert } from 'antd'
import { LikeOutlined, DislikeOutlined, SendOutlined } from '@ant-design/icons'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { openAskSession, sendAskMessage } from './services/askAutomatisorChat.js'
import { chatBubbleTint, borderGray, brandNavy } from './tagStyles.js'

const { Text } = Typography
const { TextArea } = Input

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
 *   signalKey       — signal row key (string) or 'fitment'
 *   signalMeta      — { signal, description } for system prompt focus
 *
 * Optional layout props (rendered above the chat thread):
 *   header          — ReactNode shown at top of drawer
 *   decision        — ReactNode shown below header
 */
function AskAutomatisorPanel({ open, onClose, accountId, contextScope, signalKey, signalMeta, header, decision }) {
  const [messages, setMessages] = useState([])
  const [sessionId, setSessionId] = useState(null)
  const [question, setQuestion] = useState('')
  const [loading, setLoading] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState(null)
  const bottomRef = useRef(null)
  const loadingRef = useRef(false)

  const hasLiveChat = !!(accountId && contextScope && signalKey)

  // Open session and load history when drawer opens.
  // loadingRef guards against React StrictMode double-fire which would
  // cause two concurrent INSERTs and a 409 unique-constraint race.
  useEffect(() => {
    if (!open || !hasLiveChat) return
    if (loadingRef.current) return
    loadingRef.current = true
    setLoading(true)
    setError(null)
    openAskSession({ accountId, contextScope, signalKey })
      .then(({ sessionId: sid, messages: msgs }) => {
        setSessionId(sid)
        setMessages(msgs)
      })
      .catch((err) => setError(err.message))
      .finally(() => {
        setLoading(false)
        loadingRef.current = false
      })
  }, [open, accountId, contextScope, signalKey, hasLiveChat])

  // Scroll to bottom when messages change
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
    // Optimistic user bubble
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
      // Remove the optimistic bubble on error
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
          Ask Automatisor
        </Text>
      }
      open={open}
      onClose={onClose}
      styles={{ wrapper: { width: '70%' } }}
      destroyOnClose={false}
    >
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        {header && <div>{header}</div>}
        {decision && <div style={{ marginTop: 12 }}>{decision}</div>}

        {(header || decision) && (
          <Divider style={{ margin: '16px 0', borderColor: borderGray }} />
        )}

        {/* Chat thread */}
        <div style={{ flex: 1, overflowY: 'auto', paddingRight: 4 }}>
          {loading && (
            <div style={{ textAlign: 'center', padding: 32 }}>
              <Spin />
            </div>
          )}

          {!loading && messages.length === 0 && (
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

        {/* Input bar */}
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

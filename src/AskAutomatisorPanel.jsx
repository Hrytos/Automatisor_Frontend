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
import {
  createFacilityAskSession,
  isFacilityReportTopic,
  listFacilityAskSessions,
  loadAskSessionMessages,
  openAskSession,
  sendAskMessage,
} from './services/askAutomatisorChat.js'
import { chatBubbleTint, borderGray, brandNavy } from './tagStyles.js'

const { Text } = Typography
const { TextArea } = Input

// Module-level guard so React StrictMode double-mount cannot seed the same session twice.
const seededSessionKeys = new Set()

function sessionSeedKey(accountId, contextScope, topic, topicRef, sessionId) {
  return `${accountId}|${contextScope}|${topic}|${topicRef || ''}|${sessionId || ''}`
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
 *   accountId       — platform account UUID
 *   contextScope    — 'account' | 'messaging' | site address
 *   topic           — CHAT_TOPIC.signal | fitment | icp | messaging | facility_report
 *   topicRef        — signal key, icp id, or messaging subkey (not used for facility_report)
 *   signalMeta      — { signal, description } for system prompt focus
 *
 * Facility report sessions support History + New Chat.
 */
function AskAutomatisorPanel({
  open,
  onClose,
  accountId,
  contextScope,
  topic,
  topicRef = '',
  signalMeta,
  initialQuestion,
  header,
  decision,
  titleSuffix,
  showChatControls,
}) {
  const [messages, setMessages] = useState([])
  const [sessionId, setSessionId] = useState(null)
  const [sessions, setSessions] = useState([])
  const [historyOpen, setHistoryOpen] = useState(false)
  const [question, setQuestion] = useState('')
  const [loading, setLoading] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState(null)
  const bottomRef = useRef(null)
  const historyRef = useRef(null)
  const loadingRef = useRef(false)
  const signalMetaRef = useRef(signalMeta)
  signalMetaRef.current = signalMeta

  const hasLiveChat = !!(accountId && contextScope && topic)
  const facilityChat = isFacilityReportTopic(topic)

  // Open session, load history, and seed the first question when history is empty.
  useEffect(() => {
    if (!open || !hasLiveChat) return
    if (loadingRef.current) return
    loadingRef.current = true
    setLoading(true)
    setError(null)
    setHistoryOpen(false)

    openAskSession({ accountId, contextScope, topic, topicRef })
      .then(async ({ sessionId: sid, messages: msgs, sessions: facilitySessions }) => {
        setSessionId(sid)
        setMessages(msgs)
        if (facilityChat) setSessions(facilitySessions || [])
        setLoading(false)
        loadingRef.current = false

        const seed = typeof initialQuestion === 'string' ? initialQuestion.trim() : ''
        if (!seed || msgs.length > 0) return

        const seedKey = sessionSeedKey(accountId, contextScope, topic, topicRef, sid)
        if (seededSessionKeys.has(seedKey)) return
        seededSessionKeys.add(seedKey)

        setSending(true)
        setMessages([{ role: 'user', content: seed }])
        try {
          const { messages: updated, title } = await sendAskMessage({
            sessionId: sid,
            accountId,
            contextScope,
            topic,
            signalMeta: signalMetaRef.current,
            userText: seed,
          })
          setMessages(updated)
          if (facilityChat && title) {
            setSessions((prev) =>
              prev.map((s) =>
                s.sessionId === sid ? { ...s, title, displayLabel: title } : s,
              ),
            )
          }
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

    return () => {
      loadingRef.current = false
    }
  }, [open, accountId, contextScope, topic, topicRef, hasLiveChat, initialQuestion, facilityChat])

  useEffect(() => {
    if (bottomRef.current) {
      bottomRef.current.scrollIntoView({ behavior: 'smooth' })
    }
  }, [messages, sending])

  useEffect(() => {
    if (!historyOpen) return undefined
    const onClickOutside = (e) => {
      if (historyRef.current && !historyRef.current.contains(e.target)) {
        setHistoryOpen(false)
      }
    }
    document.addEventListener('mousedown', onClickOutside)
    return () => document.removeEventListener('mousedown', onClickOutside)
  }, [historyOpen])

  const refreshFacilitySessions = async () => {
    if (!facilityChat || !accountId || !contextScope) return
    const list = await listFacilityAskSessions({ accountId, contextScope })
    setSessions(list)
  }

  const handleNewChat = async () => {
    if (!facilityChat || !accountId || !contextScope || sending) return
    setError(null)
    setHistoryOpen(false)
    setLoading(true)
    try {
      const { sessionId: sid, messages: msgs, session } = await createFacilityAskSession({
        accountId,
        contextScope,
      })
      setSessionId(sid)
      setMessages(msgs)
      setSessions((prev) => [session, ...prev.filter((s) => s.sessionId !== sid)])
    } catch (err) {
      setError(err.message || 'Could not start a new chat.')
    } finally {
      setLoading(false)
    }
  }

  const handleHistorySelect = async (session) => {
    if (!session?.sessionId || session.sessionId === sessionId) {
      setHistoryOpen(false)
      return
    }
    setHistoryOpen(false)
    setLoading(true)
    setError(null)
    try {
      const { messages: msgs } = await loadAskSessionMessages(session.sessionId)
      setSessionId(session.sessionId)
      setMessages(msgs)
    } catch (err) {
      setError(err.message || 'Could not load conversation.')
    } finally {
      setLoading(false)
    }
  }

  const toggleHistory = async () => {
    if (!facilityChat) return
    const next = !historyOpen
    setHistoryOpen(next)
    if (next) {
      try {
        await refreshFacilitySessions()
      } catch (err) {
        setError(err.message || 'Could not load chat history.')
      }
    }
  }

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
      const { messages: updated, title } = await sendAskMessage({
        sessionId,
        accountId,
        contextScope,
        topic,
        signalMeta,
        userText: text,
      })
      setMessages(updated)
      if (facilityChat && title) {
        setSessions((prev) =>
          prev.map((s) =>
            s.sessionId === sessionId ? { ...s, title, displayLabel: title } : s,
          ),
        )
      }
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

        <div
          ref={historyRef}
          style={{
            display: 'flex',
            gap: 16,
            fontSize: 16,
            color: 'rgba(0,0,0,0.55)',
            marginBottom: 12,
            position: 'relative',
          }}
        >
          <Tooltip title="Save to Notes">
            <SnippetsOutlined style={{ cursor: 'pointer' }} />
          </Tooltip>
          {(facilityChat || showChatControls) && (
            <>
              <Tooltip title="History">
                <HistoryOutlined
                  style={{ cursor: 'pointer' }}
                  onClick={facilityChat ? toggleHistory : undefined}
                />
              </Tooltip>
              <Tooltip title="New Chat">
                <PlusCircleOutlined
                  style={{
                    cursor: facilityChat && (sending || loading) ? 'not-allowed' : 'pointer',
                  }}
                  onClick={facilityChat ? handleNewChat : undefined}
                />
              </Tooltip>
            </>
          )}

          {facilityChat && historyOpen && (
            <div
              style={{
                position: 'absolute',
                top: 28,
                left: 0,
                zIndex: 20,
                width: 360,
                maxHeight: 320,
                overflow: 'auto',
                background: '#fff',
                border: `1px solid ${borderGray}`,
                borderRadius: 8,
                boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
                padding: 8,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '4px 8px 10px',
                }}
              >
                <Text strong>History</Text>
                <Button type="link" size="small" onClick={handleNewChat} disabled={loading || sending}>
                  + New chat
                </Button>
              </div>
              {sessions.length === 0 ? (
                <Text type="secondary" style={{ display: 'block', padding: '8px 12px' }}>
                  No previous chats.
                </Text>
              ) : (
                sessions.map((session) => (
                  <button
                    key={session.sessionId}
                    type="button"
                    onClick={() => handleHistorySelect(session)}
                    style={{
                      display: 'block',
                      width: '100%',
                      textAlign: 'left',
                      border: 'none',
                      background: session.sessionId === sessionId ? '#F5F6F9' : 'transparent',
                      borderRadius: 6,
                      padding: '10px 12px',
                      cursor: 'pointer',
                    }}
                  >
                    <Text style={{ display: 'block' }}>{session.displayLabel}</Text>
                    {session.updatedAt ? (
                      <Text type="secondary" style={{ fontSize: 11 }}>
                        {new Date(session.updatedAt).toLocaleString()}
                      </Text>
                    ) : null}
                  </button>
                ))
              )}
            </div>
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
              {facilityChat
                ? 'Ask a question about this facility report to get started.'
                : 'Ask a question about this signal or account context to get started.'}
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
            placeholder={
              facilityChat ? 'Ask about this facility report…' : 'Ask about this signal or context…'
            }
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

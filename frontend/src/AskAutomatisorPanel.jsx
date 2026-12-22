import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Input, Button, Space, Typography, Spin, Alert, Tooltip, Avatar, Popover, message } from 'antd'
import Drawer from './AppDrawer.jsx'
import {
  LikeOutlined,
  DislikeOutlined,
  SendOutlined,
  HistoryOutlined,
  PlusCircleOutlined,
  PlusOutlined,
  SnippetsOutlined,
  CloseOutlined,
  ShareAltOutlined,
} from '@ant-design/icons'
import ChatContextCard from './ChatContextCard.jsx'
import { replyDraftMarkdown } from './components/ReplyDraftCard.jsx'
import ShareChatModal from './ShareChatModal.jsx'
import { PersonAvatar } from './components/RecipientPicker.jsx'
import { listChatShareCandidates } from './api/teamMembers.js'
import { shareAskChat } from './api/chatShare.js'
import {
  matchingTeammates,
  mentionQueryAt,
  messageUsesMentionInvite,
  resolveMentionedPeople,
  splitMentionParts,
} from './lib/chatMentions.js'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  createFacilitiesAskSession,
  createFacilityAskSession,
  isFacilitiesPortfolioTopic,
  isFacilityReportTopic,
  isIcpTopic,
  listAskSessions,
  loadAskSessionMessages,
  openAskSession,
  resolveIcpSegmentAskSeed,
  sendAskMessage,
  supportsSessionHistory,
  CHAT_TOPIC,
} from './services/askAutomatisorChat.js'
import {
  archiveHintStorageKey,
  isArchiveHintSeen,
  markArchiveHintSeen,
} from './lib/chatArchiveHint.js'
import {
  appendChatUserMessage,
  chatIdentityReady,
  chatIdentity,
  setMessageFeedback,
  forkChatSession,
  getReadableChatSession,
  removeChatParticipant,
  subscribeToChat,
} from './api/abmChat.js'
import { getCurrentAbmUser } from './lib/abmUser.js'
import { chatBubbleTint, borderGray, brandNavy, avatarMaxStyle } from './tagStyles.js'
import iconLogo from './assets/automatisor-logo-short.png'
import { capture } from './lib/analytics.js'
import { reportError } from './lib/sentry.js'

const { Text } = Typography
const { TextArea } = Input

const PORTFOLIO_STARTERS = [
  'Recommend the top 3 facilities I should focus on right now',
  'Which facilities should I set aside, and why?',
]

// Module-level guard so React StrictMode double-mount cannot seed the same session twice.
const seededSessionKeys = new Set()

function sessionSeedKey(identity, sessionId, suffix = '') {
  return [
    identity?.topic || '',
    identity?.account_id || '',
    identity?.site_id || '',
    identity?.icp_id || '',
    identity?.signal || '',
    sessionId || '',
    suffix || '',
  ].join('|')
}

const iconBtnStyle = {
  border: 'none',
  background: 'none',
  padding: 0,
  cursor: 'pointer',
  display: 'inline-flex',
  alignItems: 'center',
  color: 'inherit',
  font: 'inherit',
}

const CHAT_PEOPLE_VISIBLE = 4

function personInitials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean)
  const first = parts[0]?.[0] || '?'
  const second = parts.length > 1 ? parts[1][0] : ''
  return (first + second).toUpperCase()
}

function ChatPersonFace({ person, canRemove, onRemove }) {
  const face = (
    <Avatar size={28} style={{ background: chatBubbleTint, color: brandNavy, fontSize: 11 }}>
      {personInitials(person.name)}
    </Avatar>
  )
  if (!canRemove) {
    return <Tooltip title={person.name}>{face}</Tooltip>
  }
  return (
    <Popover
      trigger="hover"
      content={
        <div className="chat-people-popover">
          <span>{person.name}</span>
          <button type="button" className="chat-people-remove" onClick={() => onRemove(person)}>
            Remove
          </button>
        </div>
      }
    >
      {face}
    </Popover>
  )
}

function ChatPeople({ participants, iAmSharer, canShare, onShare, onRemove }) {
  const shown = participants.slice(0, CHAT_PEOPLE_VISIBLE)
  const hidden = participants.slice(CHAT_PEOPLE_VISIBLE)
  return (
    <span className="chat-people">
      <Avatar.Group className="chat-people-faces" size={28}>
        <Tooltip title="Automatisor">
          <Avatar className="chat-people-automatisor" size={28} src={iconLogo} alt="Automatisor" />
        </Tooltip>
        {shown.map((person) => (
          <ChatPersonFace
            key={person.userId}
            person={person}
            canRemove={iAmSharer && person.role === 'shared_with'}
            onRemove={onRemove}
          />
        ))}
        {hidden.length > 0 ? (
          <Tooltip title={hidden.map((person) => person.name).join(', ')}>
            <Avatar style={avatarMaxStyle}>+{hidden.length}</Avatar>
          </Tooltip>
        ) : null}
      </Avatar.Group>
      {canShare ? (
        <Tooltip title="Share chat">
          <button type="button" className="chat-people-add" aria-label="Share chat" onClick={onShare}>
            <PlusOutlined />
          </button>
        </Tooltip>
      ) : null}
    </span>
  )
}

function AssistantBubble({ content, feedback, readOnly, onFeedback, footer = null, markdownComponents = null }) {
  const iconColor = 'rgba(0,0,0,0.35)'
  const activeColor = brandNavy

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
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents || undefined}>
            {content}
          </ReactMarkdown>
        </div>
        {footer ? <div style={{ marginTop: 12 }}>{footer}</div> : null}
      </div>
      <Space size={12} style={{ marginTop: 8, fontSize: 15 }}>
        <button
          type="button"
          style={iconBtnStyle}
          aria-label="Thumbs up"
          disabled={readOnly}
          onClick={() => !readOnly && onFeedback?.('up')}
        >
          <LikeOutlined
            style={{
              cursor: readOnly ? 'default' : 'pointer',
              color: feedback === 'up' ? activeColor : iconColor,
            }}
          />
        </button>
        <button
          type="button"
          style={iconBtnStyle}
          aria-label="Thumbs down"
          disabled={readOnly}
          onClick={() => !readOnly && onFeedback?.('down')}
        >
          <DislikeOutlined
            style={{
              cursor: readOnly ? 'default' : 'pointer',
              color: feedback === 'down' ? activeColor : iconColor,
            }}
          />
        </button>
      </Space>
    </div>
  )
}

function UserBubble({ content, authorName, mine, people }) {
  const parts = splitMentionParts(content, people)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: mine ? 'flex-end' : 'flex-start' }}>
      {!mine && authorName ? (
        <Text type="secondary" style={{ fontSize: 11, marginBottom: 4 }}>
          {authorName}
        </Text>
      ) : null}
      <div
        style={{
          background: mine ? chatBubbleTint : '#fff',
          border: mine ? 'none' : '1px solid rgba(0,0,0,0.08)',
          borderRadius: 12,
          padding: '10px 16px',
          maxWidth: '80%',
        }}
      >
        <Text>
          {parts.map((part, index) =>
            part.mention ? (
              <span key={index} className="ask-mention-chip">
                {part.text}
              </span>
            ) : (
              <span key={index}>{part.text}</span>
            ),
          )}
        </Text>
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
 *   topic           — CHAT_TOPIC.* identity string
 *   icpId / signal / siteRef — lookup keys for that topic
 *   persist         — false keeps the thread in memory (draft Create Segment)
 *   signalMeta      — { signal, description } for system prompt focus
 *   markdownComponents — optional react-markdown overrides for assistant replies
 *   onAssistantReply — optional (content) => void after each new assistant reply
 *   emptyText / inputPlaceholder — optional copy for chat types without their own
 *   renderAssistantFooter — optional (message, { isLast }) => node shown inside
 *                     an assistant reply (Discover: a Research button)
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
  siteRef = '',
  icpId = '',
  signal = '',
  persist = true,
  signalMeta,
  teamId = '',
  initialQuestion,
  decision,
  mapUrl = '',
  titleSuffix,
  showChatControls,
  viewOnly = false,
  lockedSession = null,
  renderAssistantFooter = null,
  markdownComponents = null,
  onAssistantReply = null,
  emptyText = '',
  inputPlaceholder = '',
}) {
  const [messages, setMessages] = useState([])
  const [sessionId, setSessionId] = useState(null)
  const [sessions, setSessions] = useState([])
  const [historyOpen, setHistoryOpen] = useState(false)
  const [sessionArchived, setSessionArchived] = useState(false)
  const [question, setQuestion] = useState('')
  const [loading, setLoading] = useState(false)
  const [sending, setSending] = useState(false)
  const [mentionSending, setMentionSending] = useState(false)
  const composerBusy = sending || mentionSending
  const [error, setError] = useState(null)
  const [forkSourceId, setForkSourceId] = useState(null)
  const [shareOpen, setShareOpen] = useState(false)
  const [queueNote, setQueueNote] = useState('')
  const [participants, setParticipants] = useState([])
  const [teammates, setTeammates] = useState([])
  const [mentionCursor, setMentionCursor] = useState(0)
  const [mentionActive, setMentionActive] = useState(0)
  const [mentionHidden, setMentionHidden] = useState(false)
  const [myUserId, setMyUserId] = useState('')
  const [myName, setMyName] = useState('')
  const bottomRef = useRef(null)
  const composerRef = useRef(null)
  const historyRef = useRef(null)
  const loadingRef = useRef(false)
  const signalMetaRef = useRef(signalMeta)
  signalMetaRef.current = signalMeta
  const onAssistantReplyRef = useRef(onAssistantReply)
  onAssistantReplyRef.current = onAssistantReply

  const identity = useMemo(
    () => {
      const signalTopic =
        topic === CHAT_TOPIC.ACCOUNT_SIGNALS || topic === CHAT_TOPIC.FACILITY_SIGNALS
      return chatIdentity({
        topic,
        accountId,
        siteRef,
        icpId: icpId || (topic === CHAT_TOPIC.ICP ? topicRef : ''),
        signal: signalTopic ? signal || signalMeta?.signal || '' : signal || '',
      })
    },
    [topic, accountId, siteRef, icpId, topicRef, signal, signalMeta?.signal],
  )
  const hasLiveChat = persist ? chatIdentityReady(identity) : !!topic
  const sessionArgs = useMemo(
    () => ({
      accountId,
      contextScope,
      topic,
      topicRef,
      siteRef,
      icpId: identity.icp_id || '',
      signal: identity.signal || '',
      persist,
    }),
    [accountId, contextScope, topic, topicRef, siteRef, identity.icp_id, identity.signal, persist],
  )
  const facilityChat = isFacilityReportTopic(topic)
  const portfolioChat = isFacilitiesPortfolioTopic(topic)
  // Reply-draft chats show each ```draft block as a draft card, wherever they are opened.
  const assistantMarkdown = useMemo(
    () => markdownComponents || (topic === CHAT_TOPIC.REPLY_DRAFT ? replyDraftMarkdown() : null),
    [markdownComponents, topic],
  )
  const historyChat = supportsSessionHistory(topic)
  const readOnly = sessionArchived || viewOnly
  // Opened from a share: showing the sharer's snapshot until the first message creates our own copy.
  const pendingFork = !!forkSourceId
  const canMention = Boolean(sessionId && persist && !viewOnly && !pendingFork && !readOnly)
  const mention = useMemo(
    () => (canMention ? mentionQueryAt(question, mentionCursor) : null),
    [canMention, question, mentionCursor],
  )
  const mentionHits = useMemo(
    () => (mention && !mentionHidden ? matchingTeammates(teammates, mention.query) : []),
    [mention, mentionHidden, teammates],
  )
  const mentionPeople = useMemo(() => {
    const rows = []
    const seen = new Set()
    for (const person of [...participants, ...teammates]) {
      const name = String(person?.name || '').trim()
      if (!name || name === 'Teammate') continue
      const key = name.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      rows.push({ name, email: person.email || '' })
    }
    const mine = String(myName || '').trim()
    if (mine && !seen.has(mine.toLowerCase())) rows.push({ name: mine, email: '' })
    return rows
  }, [participants, teammates, myName])
  const sharedByName = lockedSession?.sharedByName || ''
  const iAmSharer = participants.some((person) => person.userId === myUserId && person.role === 'sharer')
    || (!participants.length && lockedSession?.access !== 'shared_with')
  // A chat created after the one-time sharer backfill has no participant row yet.
  // The owner still belongs on the face row.
  const visiblePeople = (!myUserId || pendingFork || lockedSession?.access === 'shared_with' || participants.some((person) => person.userId === myUserId))
    ? participants
    : [{ userId: myUserId, name: myName || 'You', role: 'sharer' }, ...participants]
  const archivedSessions = sessions.filter((row) => row.archived)
  const activeSessions = sessions.filter((row) => !row.archived)
  const showHistory = (historyChat || showChatControls) && persist

  const archiveHintKey = useMemo(() => {
    if (!hasLiveChat || !archivedSessions.length) return ''
    return archiveHintStorageKey(accountId, contextScope, topic, topicRef, archivedSessions)
  }, [hasLiveChat, accountId, contextScope, topic, topicRef, archivedSessions])

  const [archiveHintDismissed, setArchiveHintDismissed] = useState(true)

  useEffect(() => {
    if (!open || !archiveHintKey || readOnly) {
      setArchiveHintDismissed(true)
      return
    }
    setArchiveHintDismissed(isArchiveHintSeen(archiveHintKey))
  }, [open, archiveHintKey, readOnly])

  const dismissArchiveHint = useCallback(() => {
    if (archiveHintKey) markArchiveHintSeen(archiveHintKey)
    setArchiveHintDismissed(true)
  }, [archiveHintKey])

  const handleDrawerClose = useCallback(() => {
    if (archiveHintKey && !archiveHintDismissed) markArchiveHintSeen(archiveHintKey)
    onClose()
  }, [archiveHintKey, archiveHintDismissed, onClose])

  // Open session, load history, and seed the first question when history is empty.
  useEffect(() => {
    if (!open) return
    if (lockedSession?.sessionId) {
      setSessionId(lockedSession.sessionId)
      setMessages(Array.isArray(lockedSession.messages) ? lockedSession.messages : [])
      setSessionArchived(!!lockedSession.archived)
      setForkSourceId(lockedSession.access === 'grant' && !lockedSession.archived ? lockedSession.sessionId : null)
      setError(null)
      setLoading(false)
      loadingRef.current = false
      return
    }
    if (!hasLiveChat) return
    if (loadingRef.current) return
    loadingRef.current = true
    setLoading(true)
    setError(null)
    setHistoryOpen(false)

    openAskSession(sessionArgs)
      .then(async ({ sessionId: sid, messages: msgs, sessions: contextSessions, archived }) => {
        setSessionId(sid)
        setMessages(msgs)
        setSessionArchived(!!archived)
        if (historyChat) setSessions(contextSessions || [])
        setLoading(false)
        loadingRef.current = false

        if (archived) return

        const icpSeed = isIcpTopic(topic)
          ? resolveIcpSegmentAskSeed({
              topic,
              signalMeta: signalMetaRef.current,
              messages: msgs,
              initialQuestion,
            })
          : null

        const genericSeed =
          !icpSeed && typeof initialQuestion === 'string' ? initialQuestion.trim() : ''
        if (!icpSeed && (!genericSeed || msgs.length > 0)) return

        const seedPayload = icpSeed || {
          userText: genericSeed,
          icpPass: null,
          icpSiteIds: null,
          seedKeySuffix: 'generic',
        }

        const seedKey = sessionSeedKey(identity, sid, seedPayload.seedKeySuffix)
        if (seededSessionKeys.has(seedKey)) return
        seededSessionKeys.add(seedKey)

        setSending(true)
        setMessages([...msgs, { role: 'user', content: seedPayload.userText }])
        try {
          const { messages: updated, title } = await sendAskMessage({
            sessionId: sid,
            accountId,
            contextScope,
            topic,
            signalMeta: signalMetaRef.current,
            userText: seedPayload.userText,
            icpPass: seedPayload.icpPass,
            icpSiteIds: seedPayload.icpSiteIds,
            history: msgs,
          })
          setMessages(updated)
          if (historyChat && title) {
            setSessions((prev) =>
              prev.map((s) =>
                s.sessionId === sid ? { ...s, title, displayLabel: title } : s,
              ),
            )
          }
        } catch (err) {
          seededSessionKeys.delete(seedKey)
          reportError(err, { area: 'ask.seed', topic })
          setError(err.message)
          if (!msgs.length) setMessages([])
        } finally {
          setSending(false)
        }
      })
      .catch((err) => {
        reportError(err, { area: 'ask.load', topic })
        setError(err.message)
        setLoading(false)
        loadingRef.current = false
      })

    return () => {
      loadingRef.current = false
    }
  }, [open, sessionArgs, hasLiveChat, initialQuestion, historyChat, identity, accountId, contextScope, topic, topicRef, lockedSession])

  const refreshSessions = async () => {
    if (!historyChat) return
    if (facilityChat && (!accountId || !contextScope)) return
    const list = await listAskSessions(sessionArgs)
    setSessions(list)
  }

  const handleReturnToCurrent = async () => {
    if (!hasLiveChat) return
    setHistoryOpen(false)
    setLoading(true)
    setError(null)
    try {
      const { sessionId: sid, messages: msgs, sessions: contextSessions, archived } =
        await openAskSession(sessionArgs)
      setSessionId(sid)
      setMessages(msgs)
      setSessionArchived(!!archived)
      if (historyChat) setSessions(contextSessions || [])
    } catch (err) {
      reportError(err, { area: 'ask.current', topic })
      setError(err.message || 'Could not load current conversation.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (bottomRef.current) {
      bottomRef.current.scrollIntoView({ behavior: 'smooth' })
    }
  }, [messages, composerBusy])

  useEffect(() => {
    let cancel = false
    getCurrentAbmUser()
      .then((user) => {
        if (cancel) return
        const full = String(user?.full_name || '').trim()
        const joined = [user?.first_name, user?.last_name].map((part) => String(part || '').trim()).filter(Boolean).join(' ')
        setMyUserId(user?.user_id || '')
        setMyName(full || joined || String(user?.email || '').trim())
      })
      .catch(() => {})
    return () => {
      cancel = true
    }
  }, [])

  useEffect(() => {
    if (!open || !sessionId || pendingFork) {
      setParticipants([])
      return undefined
    }
    let cancel = false
    getReadableChatSession(sessionId)
      .then((row) => {
        if (!cancel) setParticipants(row.participants || [])
      })
      .catch(() => {})
    return () => {
      cancel = true
    }
  }, [open, sessionId, pendingFork])

  useEffect(() => {
    if (!open || !canMention) {
      setTeammates([])
      return undefined
    }
    let cancel = false
    listChatShareCandidates(sessionId)
      .then((rows) => {
        if (!cancel) setTeammates(rows)
      })
      .catch(() => {
        if (!cancel) setTeammates([])
      })
    return () => {
      cancel = true
    }
  }, [open, canMention, sessionId])

  useEffect(() => {
    setMentionHidden(false)
    setMentionActive(0)
  }, [mention?.start, mention?.query])

  useEffect(() => {
    const el = composerRef.current?.resizableTextArea?.textArea || composerRef.current
    if (!el || document.activeElement !== el) return
    const pos = el.selectionStart
    if (typeof pos === 'number') setMentionCursor(pos)
  }, [question])

  useEffect(() => {
    if (!open || !sessionId || pendingFork) return undefined
    return subscribeToChat(sessionId, (next) => {
      if (Array.isArray(next)) setMessages(next)
    })
  }, [open, sessionId, pendingFork])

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

  const handleNewChat = async () => {
    if (composerBusy || loading) return
    if (facilityChat && !accountId) return
    if (!facilityChat && !portfolioChat) return
    setError(null)
    setHistoryOpen(false)
    setLoading(true)
    try {
      const { sessionId: sid, messages: msgs, session } = facilityChat
        ? await createFacilityAskSession({
            accountId,
            siteRef,
          })
        : await createFacilitiesAskSession()
      setSessionId(sid)
      setMessages(msgs)
      setSessionArchived(false)
      setSessions((prev) => [session, ...prev.filter((s) => s.sessionId !== sid)])
      capture('chat session created', { topic })
    } catch (err) {
      reportError(err, { area: 'ask.new', topic })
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
      const { messages: msgs, archived } = await loadAskSessionMessages(session.sessionId)
      setSessionId(session.sessionId)
      setMessages(msgs)
      setSessionArchived(!!archived)
    } catch (err) {
      reportError(err, { area: 'ask.history', topic })
      setError(err.message || 'Could not load conversation.')
    } finally {
      setLoading(false)
    }
  }

  const handleMessageFeedback = useCallback(
    async (messageIndex, feedback) => {
      if (!sessionId || readOnly || pendingFork) return
      try {
        const updated = await setMessageFeedback(sessionId, messageIndex, feedback)
        setMessages(updated)
        capture('chat message feedback', { topic, feedback })
      } catch (err) {
        console.error('Failed to save message feedback', err)
        reportError(err, { area: 'ask.feedback', topic })
      }
    },
    [sessionId, readOnly, pendingFork, topic],
  )

  const toggleHistory = async () => {
    if (!historyChat && !showChatControls) return
    const next = !historyOpen
    if (next) dismissArchiveHint()
    setHistoryOpen(next)
    if (next) {
      try {
        await refreshSessions()
      } catch (err) {
        reportError(err, { area: 'ask.history', topic })
        setError(err.message || 'Could not load chat history.')
      }
    }
  }

  const sendQuestion = async (preset) => {
    const text = (typeof preset === 'string' ? preset : question).trim()
    if (!text || composerBusy || readOnly) return
    setQuestion('')

    if (!hasLiveChat && !forkSourceId) {
      setQuestion(text)
      return
    }
    if (persist && !sessionId) {
      setError('Session failed to load. Close and reopen to retry.')
      setQuestion(text)
      return
    }

    const mentionInvite = messageUsesMentionInvite(text)

    if (mentionInvite) {
      setMentionSending(true)
      setError(null)
      setMessages((prev) => [...prev, { role: 'user', content: text }])
      try {
        let activeSessionId = sessionId
        if (forkSourceId) {
          const copy = await forkChatSession(forkSourceId)
          activeSessionId = copy.sessionId
          setSessionId(copy.sessionId)
          setForkSourceId(null)
        }

        const stamp = new Date().toISOString()
        if (persist && activeSessionId) {
          const saved = await appendChatUserMessage(activeSessionId, [{ role: 'user', content: text, created_at: stamp }])
          setMessages(saved.messages)
          if (historyChat && saved.title) {
            setSessions((prev) =>
              prev.map((s) =>
                s.sessionId === activeSessionId ? { ...s, title: saved.title, displayLabel: saved.title } : s,
              ),
            )
          }
        }
        capture('chat mention sent', { topic })

        if (persist && activeSessionId && !readOnly) {
          const cachedTeammates = teammates
          const chatContext = { topic, accountId, siteId: siteRef, signal, signalMeta, contextScope }
          const askContext = { contextScope, signalMeta }
          void (async () => {
            try {
              const people = cachedTeammates.length
                ? cachedTeammates
                : await listChatShareCandidates(activeSessionId)
              if (!cachedTeammates.length) setTeammates(people)
              const mentioned = resolveMentionedPeople(text, people)
              if (!mentioned.length) return
              const rows = await shareAskChat({
                sessionId: activeSessionId,
                emails: mentioned.map((person) => person.email),
                askContext,
                chatContext,
              })
              const fresh = await getReadableChatSession(activeSessionId)
              setParticipants(fresh.participants || [])
              const missed = rows.filter(
                (row) => !['granted', 'granted_email_failed', 'already_granted'].includes(row.status),
              )
              if (missed.length) {
                message.warning(
                  missed.map((row) => `${row.email} was not added to this chat.`).join(' '),
                )
              }
            } catch (err) {
              reportError(err, { area: 'ask.mention.share', topic, sessionId: activeSessionId || '' })
              message.warning('Could not finish inviting everyone. Try Share chat if needed.')
            }
          })()
        }
      } catch (err) {
        reportError(err, { area: 'ask.mention', topic, sessionId: sessionId || '' })
        setError(err.message)
        setMessages((prev) => prev.slice(0, -1))
        setQuestion(text)
      } finally {
        setMentionSending(false)
      }
      return
    }

    setSending(true)
    setError(null)
    const prior = messages
    setMessages((prev) => [...prev, { role: 'user', content: text }])

    try {
      // First message on a shared chat: create the recipient's own copy, then talk in it.
      let activeSessionId = sessionId
      if (forkSourceId) {
        const copy = await forkChatSession(forkSourceId)
        activeSessionId = copy.sessionId
        setSessionId(copy.sessionId)
        setForkSourceId(null)
      }

      const { messages: updated, title } = await sendAskMessage({
        sessionId: persist ? activeSessionId : null,
        accountId,
        contextScope,
        topic,
        signalMeta,
        teamId,
        userText: text,
        history: prior,
        onQueueStatus: setQueueNote,
      })
      setMessages(updated)
      const lastReply = [...(updated || [])].reverse().find((m) => m.role === 'assistant')
      if (lastReply?.content) onAssistantReplyRef.current?.(lastReply.content)
      if (historyChat && title) {
        setSessions((prev) =>
          prev.map((s) =>
            s.sessionId === activeSessionId ? { ...s, title, displayLabel: title } : s,
          ),
        )
      }
      capture('chat message sent', { topic })
    } catch (err) {
      reportError(err, { area: 'ask.send', topic, sessionId: sessionId || '' })
      setError(err.message)
      setMessages((prev) => prev.slice(0, -1))
      setQuestion(text)
    } finally {
      setQueueNote('')
      setSending(false)
    }
  }

  const acceptMention = (person) => {
    if (!mention || !person) return
    const label = person.name || person.email
    const insert = `@${label} `
    const next = `${question.slice(0, mention.start)}${insert}${question.slice(mention.end)}`
    const pos = mention.start + insert.length
    setQuestion(next)
    setMentionCursor(pos)
    requestAnimationFrame(() => {
      const el = composerRef.current?.resizableTextArea?.textArea || composerRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(pos, pos)
    })
  }

  const syncMentionCursor = (event) => {
    setMentionCursor(event.target.selectionStart ?? 0)
  }

  const handleKeyDown = (e) => {
    if (mentionHits.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setMentionActive((index) => (index + 1) % mentionHits.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setMentionActive((index) => (index - 1 + mentionHits.length) % mentionHits.length)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setMentionHidden(true)
        return
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        acceptMention(mentionHits[Math.min(mentionActive, mentionHits.length - 1)])
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      sendQuestion()
    }
  }

  return (
    <Drawer
      analyticsName="Ask Automatisor"
      analyticsProps={{ topic, context_scope: contextScope }}
      title={
        <Text style={{ fontWeight: 600, color: brandNavy }}>
          {titleSuffix ? `Ask Automatisor: ${titleSuffix}` : 'Ask Automatisor'}
        </Text>
      }
      open={open}
      onClose={handleDrawerClose}
      size="70%"
      destroyOnClose={false}
    >
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        <div className="chat-people-row">
          <ChatPeople
            participants={visiblePeople}
            iAmSharer={iAmSharer}
            canShare={!!sessionId && persist && !viewOnly && !pendingFork}
            onShare={() => setShareOpen(true)}
            onRemove={(person) => {
              removeChatParticipant(sessionId, person.userId)
                .then(() => setParticipants((prev) => prev.filter((row) => row.userId !== person.userId)))
                .catch((err) => setError(err.message || 'Could not remove this person.'))
            }}
          />
        </div>
        <ChatContextCard
          topic={topic}
          accountId={accountId}
          siteId={siteRef}
          signal={signal}
          signalMeta={signalMeta}
          contextScope={contextScope}
          mapUrl={mapUrl}
          hasDecision={!!decision}
        >
          {decision}
        </ChatContextCard>

        <div
          ref={historyRef}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 16,
            fontSize: 16,
            color: 'rgba(0,0,0,0.55)',
            marginBottom: 12,
            position: 'relative',
            width: '100%',
          }}
        >
          <Tooltip title="Save to Notes">
            <button type="button" style={iconBtnStyle} aria-label="Save to Notes">
              <SnippetsOutlined />
            </button>
          </Tooltip>
          {sessionId && persist && !viewOnly && !pendingFork ? (
            <Tooltip title="Share">
              <button type="button" style={iconBtnStyle} aria-label="Share chat" onClick={() => setShareOpen(true)}>
                <ShareAltOutlined />
              </button>
            </Tooltip>
          ) : null}
          {showHistory && (
            <>
              <Tooltip title={archivedSessions.length ? `History (${archivedSessions.length} archived)` : 'History'}>
                <span style={{ position: 'relative', display: 'inline-flex' }}>
                  <button type="button" style={iconBtnStyle} aria-label="History" onClick={toggleHistory}>
                    <HistoryOutlined />
                  </button>
                  {archivedSessions.length > 0 && !archiveHintDismissed ? (
                    <span
                      style={{
                        position: 'absolute',
                        top: -4,
                        right: -6,
                        width: 8,
                        height: 8,
                        borderRadius: '50%',
                        background: brandNavy,
                      }}
                    />
                  ) : null}
                </span>
              </Tooltip>
              {(facilityChat || portfolioChat) && (
                <Tooltip title="New Chat">
                  <button
                    type="button"
                    style={{
                      ...iconBtnStyle,
                      cursor: composerBusy || loading ? 'not-allowed' : 'pointer',
                    }}
                    aria-label="New Chat"
                    onClick={handleNewChat}
                  >
                    <PlusCircleOutlined />
                  </button>
                </Tooltip>
              )}
            </>
          )}

          {archivedSessions.length > 0 && !readOnly && !archiveHintDismissed && (
            <span
              style={{
                marginLeft: 'auto',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                fontSize: 12,
                color: 'rgba(0,0,0,0.45)',
              }}
            >
              <Text type="secondary" style={{ fontSize: 12 }}>
                Prior chat saved —{' '}
                <Button
                  type="link"
                  size="small"
                  style={{ padding: 0, height: 'auto', fontSize: 12 }}
                  onClick={toggleHistory}
                >
                  History
                </Button>
              </Text>
              <CloseOutlined
                style={{ fontSize: 11, cursor: 'pointer', color: 'rgba(0,0,0,0.35)' }}
                onClick={dismissArchiveHint}
              />
            </span>
          )}

          {showHistory && historyOpen && (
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
                {facilityChat ? (
                  <Button type="link" size="small" onClick={handleNewChat} disabled={loading || composerBusy}>
                    + New chat
                  </Button>
                ) : readOnly ? (
                  <Button type="link" size="small" onClick={handleReturnToCurrent} disabled={loading}>
                    Current chat
                  </Button>
                ) : null}
              </div>
              {sessions.length === 0 ? (
                <Text type="secondary" style={{ display: 'block', padding: '8px 12px' }}>
                  No previous chats.
                </Text>
              ) : (
                <>
                  {archivedSessions.length > 0 ? (
                    <>
                      <Text
                        type="secondary"
                        style={{ display: 'block', padding: '4px 12px 8px', fontSize: 11 }}
                      >
                        Previous solution versions
                      </Text>
                      {archivedSessions.map((session) => (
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
                          <Text type="secondary" style={{ fontSize: 11 }}>
                            {session.forked ? 'Shared · Archived' : 'Archived'}
                            {session.archivedAt
                              ? ` · ${new Date(session.archivedAt).toLocaleString()}`
                              : ''}
                          </Text>
                        </button>
                      ))}
                    </>
                  ) : null}
                  {activeSessions.length > 0 ? (
                    <>
                      <Text
                        type="secondary"
                        style={{ display: 'block', padding: '8px 12px 8px', fontSize: 11 }}
                      >
                        Current conversation
                      </Text>
                      {activeSessions.map((session) => (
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
                          <Text type="secondary" style={{ fontSize: 11 }}>
                            {session.forked ? 'Shared' : session.sessionId === sessionId ? 'Current' : 'Active'}
                            {session.updatedAt
                              ? ` · ${new Date(session.updatedAt).toLocaleString()}`
                              : ''}
                          </Text>
                        </button>
                      ))}
                    </>
                  ) : null}
                </>
              )}
            </div>
          )}
        </div>

        {sessionArchived && !viewOnly && (
          <Alert
            type="info"
            showIcon
            title="Previous solution version"
            description="This conversation is archived and read-only. Return to the current chat to continue asking questions."
            action={
              lockedSession ? null : (
                <Button size="small" onClick={handleReturnToCurrent} disabled={loading}>
                  Current chat
                </Button>
              )
            }
          style={{ marginBottom: 12 }}
        />
        )}

        {pendingFork && (
          <Alert
            type="info"
            showIcon
            title={sharedByName ? `Shared by ${sharedByName}` : 'Shared with you'}
            description="Send a message to continue in your own copy. The original chat stays unchanged."
            style={{ marginBottom: 12 }}
          />
        )}

        {viewOnly && (
          <Alert
            type="info"
            showIcon
            title={sharedByName ? `Shared by ${sharedByName}` : 'Shared with you'}
            description="This chat was archived when the solution changed, so it can be read but not continued."
            style={{ marginBottom: 12 }}
          />
        )}

        <div style={{ flex: 1, overflowY: 'auto', paddingRight: 4 }}>
          {loading && (
            <div style={{ textAlign: 'center', padding: 32 }}>
              <Spin />
            </div>
          )}

          {!loading && messages.length === 0 && !sending && (
            <Text type="secondary" style={{ fontSize: 13 }}>
              {emptyText || (portfolioChat
                ? 'Ask about the facilities in this portfolio.'
                : facilityChat
                  ? 'Ask a question about this facility report to get started.'
                  : 'Ask a question about this signal or account context to get started.')}
            </Text>
          )}

          {!loading && (
            <Space orientation="vertical" size={20} style={{ width: '100%' }}>
              {messages.map((msg, i) =>
                msg.role === 'assistant' ? (
                  <AssistantBubble
                    key={i}
                    content={msg.content}
                    feedback={msg.feedback}
                    readOnly={readOnly || pendingFork}
                    onFeedback={(kind) => handleMessageFeedback(i, kind)}
                    footer={renderAssistantFooter?.(msg, { isLast: i === messages.length - 1 })}
                    markdownComponents={assistantMarkdown}
                  />
                ) : msg.role === 'user' ? (
                  <UserBubble
                    key={i}
                    content={msg.content}
                    authorName={msg.author_name}
                    mine={!msg.author_user_id || msg.author_user_id === myUserId}
                    people={mentionPeople}
                  />
                ) : null,
              )}

              {sending && (
                <div>
                  {queueNote ? (
                    <Text type="secondary" style={{ display: 'block', fontSize: 12, marginBottom: 8 }}>
                      {queueNote}
                    </Text>
                  ) : null}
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

        {portfolioChat && !readOnly && !loading && messages.length === 0 && !sending && (
          <div className="ask-portfolio-starters">
            {PORTFOLIO_STARTERS.map((prompt) => (
              <button
                key={prompt}
                type="button"
                className="ask-portfolio-starter"
                onClick={() => sendQuestion(prompt)}
                disabled={composerBusy || !sessionId}
              >
                {prompt}
              </button>
            ))}
          </div>
        )}

        {!readOnly && (
          <div className="ask-chat-composer-wrap">
            {mentionHits.length ? (
              <div className="ask-mention-menu" role="listbox" aria-label="Teammates">
                {mentionHits.map((person, index) => (
                  <button
                    key={person.email}
                    type="button"
                    role="option"
                    aria-selected={index === mentionActive}
                    className={index === mentionActive ? 'ask-mention-option is-active' : 'ask-mention-option'}
                    onMouseDown={(event) => {
                      event.preventDefault()
                      acceptMention(person)
                    }}
                    onMouseEnter={() => setMentionActive(index)}
                  >
                    <PersonAvatar person={person} />
                    <span className="ask-mention-option-text">
                      <span>{person.name || person.email}</span>
                      {person.name ? <span className="ask-mention-option-email">{person.email}</span> : null}
                    </span>
                  </button>
                ))}
              </div>
            ) : null}
            <div className="ask-chat-composer">
              <TextArea
                ref={composerRef}
                className="ask-chat-composer-input"
                placeholder={
                  inputPlaceholder || (portfolioChat
                    ? 'Ask about your facilities…'
                    : facilityChat
                      ? 'Ask about this facility report…'
                      : 'Ask about this signal or context…')
                }
                value={question}
                onChange={(e) => {
                  setQuestion(e.target.value)
                  syncMentionCursor(e)
                }}
                onKeyDown={handleKeyDown}
                onKeyUp={syncMentionCursor}
                onClick={syncMentionCursor}
                autoSize={{ minRows: 1, maxRows: 6 }}
                disabled={composerBusy}
              />
              <button
                type="button"
                className="ask-chat-composer-send"
                onClick={() => sendQuestion()}
                disabled={!question.trim() || composerBusy}
                aria-label="Send message"
              >
                {composerBusy ? <Spin size="small" /> : <SendOutlined />}
              </button>
            </div>
          </div>
        )}
      </div>
      <ShareChatModal
        open={shareOpen}
        sessionId={sessionId}
        askContext={{ contextScope, signalMeta }}
        chatContext={{ topic, accountId, siteId: siteRef, signal, signalMeta, contextScope }}
        onClose={() => {
          setShareOpen(false)
          if (!sessionId || pendingFork) return
          getReadableChatSession(sessionId)
            .then((row) => setParticipants(row.participants || []))
            .catch(() => {})
        }}
      />
    </Drawer>
  )
}

export default AskAutomatisorPanel

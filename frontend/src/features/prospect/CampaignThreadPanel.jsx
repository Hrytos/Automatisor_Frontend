import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, Card, Input, Select, Space, Spin, Tag, Typography, message } from 'antd'
import {
  CalendarOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  DownOutlined,
  MailOutlined,
  UpOutlined,
} from '@ant-design/icons'
import { getCampaignThread, replyToCampaignThread } from '../../api/campaignLaunch.js'
import { apiPost } from '../../lib/apiClient.js'
import { brandNavy, sequenceStoppedTagStyle } from '../../tagStyles.js'
import ReplyReceivedTag from '../../components/ReplyReceivedTag.jsx'
import AskAutomatisorPanel from '../../AskAutomatisorPanel.jsx'
import { replyDraftMarkdown } from '../../components/ReplyDraftCard.jsx'
import { CHAT_TOPIC, openAskSession, sendAskMessage } from '../../services/askAutomatisorChat.js'
import {
  ensureReplyDraft,
  extractDraft,
  forgetPendingEdit,
  keepPendingEdit,
  latestInboundNeedingReply,
  replyChatKey,
  replyDraftKey,
  replyDraftRequest,
  saveReplyEdit,
} from '../../services/replyDraft.js'
import AskButton from '../../AskButton.jsx'

const { Text, Paragraph, Title } = Typography
const { TextArea } = Input

function statusColor(status) {
  if (status === 'replied') return 'green'
  if (status === 'completed') return 'default'
  if (status === 'bounced' || status === 'failed') return 'red'
  if (status === 'paused') return 'orange'
  if (status === 'active') return 'blue'
  return 'default'
}

function isReplyReceived(enrollment) {
  const status = String(enrollment?.status || '').toLowerCase()
  if (status === 'replied') return true
  const seq = enrollment?.sequence
  if (seq?.state !== 'cancelled') return false
  const reason = String(seq.cancelReason || '')
  return reason === 'inbound_reply' || reason === 'manual_reply'
}

function shortCancelTagLabel(cancelReason) {
  const key = String(cancelReason || '')
  if (key === 'bounce') return 'Bounced'
  if (key === 'campaign_stopped') return 'Stopped'
  if (key === 'send_failed') return 'Send failed'
  if (key === 'mailbox_paused') return 'Paused'
  if (key === 'closed_early') return 'Stopped early'
  return 'Sequence stopped'
}

function statusLabel(status, enrollment) {
  const key = String(status || '').toLowerCase()
  const seq = enrollment?.sequence
  if (key === 'completed' && seq?.state === 'cancelled') return 'Stopped early'
  if (key === 'active') return 'Active'
  if (key === 'completed') return 'Completed'
  if (key === 'replied') return 'Replied'
  if (key === 'paused') return 'Paused'
  if (key === 'stopped') return 'Stopped'
  if (key === 'failed') return 'Failed'
  if (key === 'bounced') return 'Bounced'
  return status || 'Unknown'
}

function formatWhen(value) {
  if (!value) return ''
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return ''
  return parsed.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

async function enrichThreadEnrollments(rows) {
  if (!rows.length) return rows
  let next = rows
  const campaignIds = [...new Set(rows.map((row) => row.campaign_id).filter(Boolean))]
  const needNames = campaignIds.length && rows.some((row) => !row.campaignName)
  const needSteps = rows.some((row) => !row.sequenceSteps?.length)
  const details =
    needNames || needSteps
      ? await apiPost('/campaign-mail/enrollment-details', {
          campaignIds: needNames ? campaignIds : [],
          enrollmentIds: needSteps ? rows.map((row) => row.id).filter(Boolean) : [],
        }).catch(() => ({ campaigns: [], steps: [] }))
      : { campaigns: [], steps: [] }
  if (needNames) {
    const data = details.campaigns
    const nameById = new Map((data || []).map((row) => [row.campaign_id, row.name || 'Campaign']))
    next = next.map((row) => ({
      ...row,
      campaignName:
        row.campaignName || (row.campaign_id ? nameById.get(row.campaign_id) : null) || 'Campaign',
    }))
  }
  if (needSteps) {
    const stepRows = details.steps
    const stepsByEnrollment = new Map()
    for (const step of stepRows || []) {
      const list = stepsByEnrollment.get(step.enrollment_id) || []
      list.push(step)
      stepsByEnrollment.set(step.enrollment_id, list)
    }
    next = next.map((row) => {
      if (row.sequenceSteps?.length) return row
      const enrollmentSteps = (stepsByEnrollment.get(row.id) || []).sort(
        (a, b) => Number(a.step_index) - Number(b.step_index),
      )
      return {
        ...row,
        sequenceSteps: enrollmentSteps.map((step) => ({
          stepIndex: step.step_index,
          stepNumber: Number(step.step_index) + 1,
          subject: step.subject || '',
          status: step.status,
        })),
      }
    })
  }
  return next
}

function formatDue(value) {
  if (!value) return ''
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return ''
  const now = Date.now()
  const diffMs = parsed.getTime() - now
  const when = formatWhen(value)
  if (diffMs <= 0) return when ? `Due now (${when})` : 'Due now'
  if (diffMs < 24 * 60 * 60 * 1000) return when ? `Sends today · ${when}` : 'Sends today'
  return when ? `Sends ${when}` : ''
}

/** Outbound bubbles with more body text than this get expand/collapse. */
const OUTBOUND_COLLAPSE_MIN_CHARS = 100

function messageStepLabel(item, sequenceSteps, sequenceTotal) {
  if (item.direction === 'inbound') return null
  // Replies the seller wrote here need no tag: "You" and the time say enough.
  if (item.source === 'manual') return null
  const total = sequenceTotal || sequenceSteps?.length || 0
  if (!total) return item.source === 'sequence' ? 'Sequence email' : null
  if (item.step_index != null && Number.isFinite(Number(item.step_index))) {
    return `Email ${Number(item.step_index) + 1} of ${total}`
  }
  const subject = String(item.subject || '').trim()
  const match = (sequenceSteps || []).find(
    (step) => step.status === 'sent' && subject && step.subject?.trim() === subject,
  )
  if (match) return `Email ${match.stepNumber} of ${total}`
  if (item.source === 'sequence') return 'Sequence email'
  return null
}

function ThreadMessageBubble({ item, stepLabel, expanded, onToggleExpanded }) {
  const isOutbound = item.direction === 'outbound'
  const body = item.body || ''
  const collapsible = isOutbound && body.trim().length > OUTBOUND_COLLAPSE_MIN_CHARS
  const collapsed = collapsible && !expanded
  const bubbleClass =
    item.direction === 'outbound'
      ? 'campaign-thread__bubble campaign-thread__bubble--out'
      : 'campaign-thread__bubble campaign-thread__bubble--in'

  return (
    <article
      className={
        collapsed ? `${bubbleClass} campaign-thread__bubble--folded` : bubbleClass
      }
    >
      <div className="campaign-thread__bubble-meta">
        <Text strong>
          {item.direction === 'outbound' ? 'You' : item.from_name || item.from_email || 'Reply'}
        </Text>
        {stepLabel ? (
          <Tag variant="filled" className="campaign-thread__bubble-step">
            {stepLabel}
          </Tag>
        ) : null}
        {item.source === 'hubspot' ? (
          <Tag variant="filled" className="campaign-thread__bubble-step">
            HubSpot
          </Tag>
        ) : null}
        <Text type="secondary">{formatWhen(item.occurred_at)}</Text>
        {collapsible ? (
          <Button
            type="link"
            size="small"
            className="campaign-thread__bubble-toggle"
            icon={expanded ? <UpOutlined /> : <DownOutlined />}
            onClick={onToggleExpanded}
            aria-expanded={expanded}
          >
            {expanded ? 'Collapse' : 'Expand'}
          </Button>
        ) : null}
      </div>
      {collapsed ? (
        item.subject ? (
          <Text type="secondary" className="campaign-thread__bubble-folded-line" ellipsis>
            {item.subject}
          </Text>
        ) : (
          <Text type="secondary" className="campaign-thread__bubble-folded-line">
            {body.trim().split(/\s+/).slice(0, 12).join(' ')}…
          </Text>
        )
      ) : (
        <>
          {item.subject ? <Text className="campaign-thread__bubble-subject">{item.subject}</Text> : null}
          <Paragraph className="campaign-thread__bubble-body">{body}</Paragraph>
        </>
      )}
    </article>
  )
}

function NextSequenceCard({ enrollment }) {
  const seq = enrollment?.sequence
  if (!seq?.total) {
    return (
      <div className="campaign-thread__next campaign-thread__next--empty">
        <Text type="secondary">No sequence steps are queued for this recipient.</Text>
      </div>
    )
  }

  const { total, sentCount, state, nextStep } = seq

  if (state === 'scheduled' && nextStep) {
    return (
      <div className="campaign-thread__next">
        <Text type="secondary" className="campaign-thread__label">
          Sequence
        </Text>
        <div className="campaign-thread__next-head">
          <MailOutlined style={{ color: brandNavy }} />
          <Text strong>Next in sequence</Text>
          <Tag color="processing">{`Email ${nextStep.stepNumber} of ${total}`}</Tag>
        </div>
        <Title level={5} style={{ margin: '8px 0 4px', fontWeight: 600 }}>
          {nextStep.subject || 'Follow-up email'}
        </Title>
        <Text type="secondary" className="campaign-thread__next-when">
          <CalendarOutlined /> {formatDue(nextStep.dueAt)}
        </Text>
      </div>
    )
  }

  if (state === 'complete') {
    return (
      <div className="campaign-thread__next campaign-thread__next--muted">
        <div className="campaign-thread__next-head">
          <CheckCircleOutlined style={{ color: '#52c41a' }} />
          <Text strong>Sequence complete</Text>
          <Tag>{`${sentCount} of ${total} sent`}</Tag>
        </div>
        <Text type="secondary">All automated emails in this sequence have been sent.</Text>
      </div>
    )
  }

  if (state === 'cancelled') {
    const reason = String(seq.cancelReason || '')
    if (reason === 'inbound_reply' || reason === 'manual_reply') {
      return null
    }
    return (
      <div className="campaign-thread__next campaign-thread__next--compact">
        <Tag variant="filled" style={sequenceStoppedTagStyle}>
          {shortCancelTagLabel(reason)}
        </Tag>
      </div>
    )
  }

  if (state === 'failed') {
    return (
      <div className="campaign-thread__next campaign-thread__next--warn">
        <div className="campaign-thread__next-head">
          <ClockCircleOutlined />
          <Text strong>Sequence paused</Text>
        </div>
        <Text type="secondary">A send failed. Fix the mailbox or relaunch to continue.</Text>
      </div>
    )
  }

  return (
    <div className="campaign-thread__next campaign-thread__next--muted">
      <Text type="secondary">
        {sentCount} of {total} sequence {total === 1 ? 'email' : 'emails'} sent.
      </Text>
    </div>
  )
}

function firstNameOf(name, email) {
  const first = String(name || '').trim().split(/\s+/)[0]
  return first || String(email || '').split('@')[0] || 'them'
}

/** A ```draft block in an Ask reply: the email itself, with a button to put it in the reply box. */
const chatApi = { openAskSession, sendAskMessage }

export default function CampaignThreadPanel({
  projectId,
  accountId,
  refreshToken = 0,
  embedded = false,
  variant = 'card',
  fitParent = false,
  focusEnrollmentId = null,
  hideRecipientPicker = false,
}) {
  const [enrollments, setEnrollments] = useState([])
  const [selectedId, setSelectedId] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [expandedMessageIds, setExpandedMessageIds] = useState(() => new Set())
  const [draftStatus, setDraftStatus] = useState('idle')
  const [draftError, setDraftError] = useState('')
  const [draftRetry, setDraftRetry] = useState(0)
  const [askOpen, setAskOpen] = useState(false)
  // The composer text, and the last text Automatisor put there. While they match,
  // the person has not edited it, so a newer draft may replace it.
  const draftRef = useRef('')
  draftRef.current = draft
  const autoDraftRef = useRef('')
  // The draft chat this reply box saves to, and the text it last saved.
  const draftSessionRef = useRef(null)
  const lastSavedRef = useRef('')
  const [saveState, setSaveState] = useState('idle')
  const threadRootRef = useRef(null)
  const fitScrollRef = useRef(null)
  const fitFooterRef = useRef(null)

  const syncDrawerScrollHeight = useCallback(() => {
    if (!fitParent || !fitScrollRef.current || !threadRootRef.current) return
    const drawerBody = threadRootRef.current.closest('.ant-drawer-body')
    if (!drawerBody) return
    const drawerBottom = drawerBody.getBoundingClientRect().bottom
    const scrollTop = fitScrollRef.current.getBoundingClientRect().top
    const footerHeight = fitFooterRef.current?.offsetHeight ?? 0
    const padding = 16
    const height = Math.max(200, Math.floor(drawerBottom - scrollTop - footerHeight - padding))
    fitScrollRef.current.style.height = `${height}px`
    fitScrollRef.current.style.maxHeight = `${height}px`
  }, [fitParent])

  useLayoutEffect(() => {
    if (!fitParent) return undefined
    syncDrawerScrollHeight()
    const targets = []
    const drawerBody = threadRootRef.current?.closest('.ant-drawer-body')
    if (drawerBody) targets.push(drawerBody)
    if (threadRootRef.current) targets.push(threadRootRef.current)
    const ro = new ResizeObserver(() => syncDrawerScrollHeight())
    targets.forEach((node) => ro.observe(node))
    window.addEventListener('resize', syncDrawerScrollHeight)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', syncDrawerScrollHeight)
    }
  }, [fitParent, syncDrawerScrollHeight, loading, enrollments.length, selectedId, draft])

  useEffect(() => {
    if (!fitParent || loading) return
    const id = window.requestAnimationFrame(syncDrawerScrollHeight)
    return () => window.cancelAnimationFrame(id)
  }, [fitParent, loading, syncDrawerScrollHeight, selectedId])

  const load = useCallback(async () => {
    if (!projectId || !accountId) return
    try {
      const result = await getCampaignThread({ projectId, accountId })
      const rows = await enrichThreadEnrollments(result?.enrollments || [])
      setEnrollments(rows)
      setSelectedId((current) => {
        if (focusEnrollmentId && rows.some((r) => r.id === focusEnrollmentId)) return focusEnrollmentId
        return current && rows.some((r) => r.id === current) ? current : rows[0]?.id || null
      })
      setError('')
    } catch (err) {
      setError(err.message || 'Could not load the thread')
    } finally {
      setLoading(false)
    }
  }, [projectId, accountId, focusEnrollmentId])

  useEffect(() => {
    setLoading(true)
    load()
  }, [load, refreshToken])

  useEffect(() => {
    const timer = window.setInterval(load, 15000)
    return () => window.clearInterval(timer)
  }, [load])

  const selected = enrollments.find((row) => row.id === selectedId) || null
  const closed = selected && ['bounced', 'stopped'].includes(selected.status)

  // Draft the next reply when the prospect spoke last and this person can answer.
  const latestInbound =
    selected && selected.senderIsMe && !closed ? latestInboundNeedingReply(selected.messages) : null
  const draftKey = replyDraftKey(selected?.id, latestInbound)
  const draftEnrollmentId = draftKey ? selected?.id : null
  // One chat per person, shared by the Prospect panel and the Conversations page.
  // Each new reply from them adds a draft request, so earlier drafts stay in context.
  const chatKey = draftKey ? replyChatKey(selected?.id) : ''
  const draftRecipientName = draftKey ? selected?.recipient_name || selected?.recipient_email || '' : ''
  const draftCampaignName = draftKey ? selected?.campaignName || '' : ''
  const draftRequest = draftKey ? replyDraftRequest() : ''

  // Each person has their own reply box. Switching person empties it; their own
  // saved text (if any) loads back in below. The old text was already saved to
  // the previous person's chat when the autosave effect cleaned up.
  const composerPersonRef = useRef(selected?.id || null)
  useEffect(() => {
    const personId = selected?.id || null
    if (composerPersonRef.current === personId) return
    composerPersonRef.current = personId
    draftRef.current = ''
    autoDraftRef.current = ''
    lastSavedRef.current = ''
    draftSessionRef.current = null
    setDraft('')
    setSaveState('idle')
    setAskOpen(false)
  }, [selected?.id])

  const putDraftInComposer = useCallback((text, { auto = false } = {}) => {
    const value = String(text || '').trim()
    if (!value) return
    if (auto && draftRef.current.trim() && draftRef.current !== autoDraftRef.current) return
    autoDraftRef.current = value
    setDraft(value)
  }, [])

  useEffect(() => {
    if (!draftKey || !draftEnrollmentId) {
      setDraftStatus('idle')
      setDraftError('')
      return undefined
    }
    let cancelled = false
    draftSessionRef.current = null
    setSaveState('idle')
    if (draftRef.current === autoDraftRef.current) {
      autoDraftRef.current = ''
      setDraft('')
    }
    setDraftStatus('loading')
    setDraftError('')
    ensureReplyDraft({
      chat: chatApi,
      accountId,
      chatKey,
      draftKey,
      request: draftRequest,
      inbound: latestInbound,
      signalMeta: {
        projectId,
        enrollmentId: draftEnrollmentId,
        replyBoxText: draftRef.current,
        replyBoxFor: draftKey,
        recipientName: draftRecipientName,
        campaignName: draftCampaignName,
      },
    })
      .then(({ draft: text, sessionId, edit }) => {
        if (cancelled) return
        draftSessionRef.current = sessionId || null
        // The person's own saved text wins over Automatisor's draft.
        if (typeof edit === 'string') {
          autoDraftRef.current = text || ''
          lastSavedRef.current = edit
          setDraft(edit)
          setSaveState('saved')
          setDraftStatus(text ? 'ready' : 'edited')
          return
        }
        if (!text) {
          setDraftStatus('error')
          setDraftError('Automatisor could not write a draft this time.')
          return
        }
        lastSavedRef.current = text
        putDraftInComposer(text, { auto: true })
        setDraftStatus('ready')
      })
      .catch((err) => {
        if (cancelled) return
        setDraftStatus('error')
        setDraftError(err.message || 'Could not draft a reply.')
      })
    return () => {
      cancelled = true
    }
  }, [
    draftKey,
    chatKey,
    draftRequest,
    draftEnrollmentId,
    draftRecipientName,
    draftCampaignName,
    accountId,
    projectId,
    draftRetry,
    putDraftInComposer,
  ])

  // Save the reply box as the person types: in this browser at once, on the server
  // after a pause, and right away when they leave this thread.
  useEffect(() => {
    if (!draftKey || draftStatus === 'loading' || draft === lastSavedRef.current) return undefined
    // Just switched person: this text belongs to the previous one (already saved there).
    if (draftRef.current !== draft || !draftKey.startsWith(`reply:${composerPersonRef.current}:`)) return undefined
    keepPendingEdit(draftKey, draft)
    const sessionId = draftSessionRef.current
    const text = draft
    let done = false
    const save = () => {
      if (done) return
      done = true
      setSaveState('saving')
      saveReplyEdit({ sessionId, draftKey, text })
        .then(() => {
          lastSavedRef.current = text
          if (draftRef.current === text) setSaveState(sessionId ? 'saved' : 'local')
        })
        .catch(() => setSaveState('local'))
    }
    const timer = window.setTimeout(save, 1000)
    return () => {
      window.clearTimeout(timer)
      // A new keystroke reschedules; leaving the thread with this text saves it now.
      if (draftRef.current === text) save()
    }
  }, [draft, draftKey, draftStatus])

  const draftMarkdown = useMemo(
    () =>
      replyDraftMarkdown((value) => {
        putDraftInComposer(value)
        setAskOpen(false)
        message.success('Draft is in the reply box')
      }),
    [putDraftInComposer],
  )

  const onAskReply = useCallback(
    (content) => {
      const text = extractDraft(content)
      if (!text) return
      putDraftInComposer(text)
      setDraftStatus('ready')
      message.success('New draft is in the reply box')
    },
    [putDraftInComposer],
  )

  const toggleMessageExpanded = useCallback((messageId) => {
    setExpandedMessageIds((prev) => {
      const next = new Set(prev)
      if (next.has(messageId)) next.delete(messageId)
      else next.add(messageId)
      return next
    })
  }, [])

  const sendReply = async () => {
    if (!selected || !draft.trim()) return
    setSending(true)
    try {
      await replyToCampaignThread({ enrollmentId: selected.id, body: draft.trim() })
      if (draftKey) forgetPendingEdit(draftKey)
      lastSavedRef.current = ''
      autoDraftRef.current = ''
      setDraft('')
      message.success('Reply sent')
      await load()
    } catch (err) {
      message.error(err.message || 'Could not send the reply')
    } finally {
      setSending(false)
    }
  }

  const threadClass = fitParent ? 'campaign-thread campaign-thread--fit' : 'campaign-thread'

  const body = (
    <div className={threadClass} ref={fitParent ? threadRootRef : undefined}>
      {error ? <Alert type="error" showIcon title={error} style={{ marginBottom: 12 }} /> : null}
      {!loading && !enrollments.length ? (
        <Text type="secondary">
          No thread yet for this account. Messages appear here once the first email is sent.
        </Text>
      ) : null}
      {enrollments.length ? (
        <>
          <div
            className="campaign-thread__toolbar"
            style={hideRecipientPicker ? { display: 'none' } : undefined}
          >
            <div className="campaign-thread__toolbar-recipient">
              {hideRecipientPicker ? null : (
                <Text type="secondary" className="campaign-thread__label">
                  Recipient
                </Text>
              )}
              <div className="campaign-thread__recipient-row">
                {hideRecipientPicker ? null : (
                  <Select
                    value={selectedId}
                    onChange={setSelectedId}
                    className="campaign-thread__recipient"
                    classNames={{ popup: { root: 'recipient-picker-dropdown' } }}
                    options={enrollments.map((row) => ({
                      value: row.id,
                      label: (
                        <span className="campaign-thread__recipient-option">
                          <span className="campaign-thread__recipient-name">
                            {row.recipient_name || row.recipient_email}
                          </span>
                          {isReplyReceived(row) ? <ReplyReceivedTag /> : null}
                        </span>
                      ),
                    }))}
                  />
                )}
                {selected ? (
                  isReplyReceived(selected) ? (
                    <ReplyReceivedTag />
                  ) : (
                    <Tag
                      color={statusColor(selected.status)}
                      className="campaign-thread__status-tag campaign-thread__status-tag--inline"
                    >
                      {statusLabel(selected.status, selected)}
                    </Tag>
                  )
                ) : null}
              </div>
            </div>
          </div>

          {selected ? (
            (() => {
              const sequenceSteps = selected.sequenceSteps || []
              const sequenceTotal = selected.sequence?.total || sequenceSteps.length
              // Opened / Clicked show inside the chat, in time order with the messages.
              const timeOf = (value) => {
                const ms = new Date(value).getTime()
                return Number.isNaN(ms) ? 0 : ms
              }
              const timeline = [
                ...(selected.messages || []).map((item) => ({
                  kind: 'message',
                  key: item.id,
                  at: timeOf(item.occurred_at),
                  item,
                })),
                ...(selected.opened_at
                  ? [{ kind: 'event', key: 'opened', at: timeOf(selected.opened_at), label: 'Opened', when: selected.opened_at }]
                  : []),
                ...(selected.clicked_at
                  ? [{ kind: 'event', key: 'clicked', at: timeOf(selected.clicked_at), label: 'Clicked a link', when: selected.clicked_at }]
                  : []),
              ].sort((a, b) => a.at - b.at)
              const messageList = (
                <div className="campaign-thread__messages" aria-label="Message thread">
                  {timeline.map((entry) =>
                    entry.kind === 'event' ? (
                      <div key={entry.key} className="campaign-thread__event">
                        <span>
                          {entry.label} · {formatWhen(entry.when)}
                        </span>
                      </div>
                    ) : (
                      <ThreadMessageBubble
                        key={entry.key}
                        item={entry.item}
                        stepLabel={messageStepLabel(entry.item, sequenceSteps, sequenceTotal)}
                        expanded={expandedMessageIds.has(entry.item.id)}
                        onToggleExpanded={() => toggleMessageExpanded(entry.item.id)}
                      />
                    ),
                  )}
                  {!selected.messages?.length ? (
                    <Text type="secondary">Waiting for the first send to leave the mailbox.</Text>
                  ) : null}
                </div>
              )

              // Only problems stay up here. Opened / Clicked live in the chat below.
              const signalsBlock =
                selected.bounce_reason ||
                selected.stepError ||
                selected.pause_reason === 'grant_expired' ? (
                  <div className="campaign-thread__signals">
                    <Space size={[12, 8]} wrap>
                      {selected.bounce_reason ? <Text type="danger">{selected.bounce_reason}</Text> : null}
                      {selected.stepError ? <Text type="danger">{selected.stepError}</Text> : null}
                      {selected.pause_reason === 'grant_expired' ? (
                        <Text type="warning">Mailbox needs reconnecting in Settings.</Text>
                      ) : null}
                    </Space>
                  </div>
                ) : null

              const composerBlock =
                selected.senderIsMe && !closed ? (
                  <div className="campaign-thread__composer">
                    {draftKey ? (
                      <div className="reply-draft-bar">
                        <span className="reply-draft-bar__status">
                          {draftStatus === 'loading' ? (
                            <>
                              <Spin size="small" /> Automatisor is drafting your reply…
                            </>
                          ) : draftStatus === 'error' ? (
                            <>
                              <Text type="danger">{draftError}</Text>{' '}
                              <Button type="link" size="small" onClick={() => setDraftRetry((n) => n + 1)}>
                                Try again
                              </Button>
                            </>
                          ) : draftStatus === 'edited' ? (
                            'Your saved reply. Ask Automatisor for help or a new draft.'
                          ) : (
                            'Automatisor drafted this reply. Edit it here, or ask Automatisor why and for changes.'
                          )}
                          {saveState === 'saving' ? (
                            <span className="reply-draft-bar__saved">Saving…</span>
                          ) : saveState === 'saved' ? (
                            <span className="reply-draft-bar__saved">Edits saved</span>
                          ) : saveState === 'local' ? (
                            <span className="reply-draft-bar__saved">Saved on this device</span>
                          ) : null}
                        </span>
                        <span className="reply-draft-bar__ask">
                          <AskButton
                            disabled={draftStatus === 'loading'}
                            onClick={() => setAskOpen(true)}
                            trackEvent="reply draft ask clicked"
                          />
                        </span>
                      </div>
                    ) : null}
                    <Text type="secondary" className="campaign-thread__composer-hint">
                      Replying stops any remaining automated sequence for this person.
                    </Text>
                    <TextArea
                      autoSize={fitParent ? { minRows: 2, maxRows: 6 } : { minRows: 3, maxRows: 8 }}
                      value={draft}
                      placeholder={draftStatus === 'loading' ? 'Drafting…' : 'Write a reply…'}
                      onChange={(event) => setDraft(event.target.value)}
                    />
                    <Button type="primary" loading={sending} disabled={!draft.trim()} onClick={sendReply}>
                      Send reply
                    </Button>
                  </div>
                ) : selected && !selected.senderIsMe ? (
                  <Text type="secondary" className="campaign-thread__readonly">
                    You can read this thread. Replies send from the mailbox that launched it.
                  </Text>
                ) : null

              if (fitParent) {
                return (
                  <div className="campaign-thread__fit-layout">
                    <div className="campaign-thread__fit-top">
                      <NextSequenceCard enrollment={selected} />
                      {signalsBlock}
                    </div>
                    <div ref={fitScrollRef} className="campaign-thread__fit-scroll">
                      {messageList}
                    </div>
                    {composerBlock ? (
                      <div ref={fitFooterRef} className="campaign-thread__fit-footer">
                        {composerBlock}
                      </div>
                    ) : null}
                  </div>
                )
              }

              return (
                <>
                  <NextSequenceCard enrollment={selected} />
                  {signalsBlock}
                  {messageList}
                  {composerBlock}
                </>
              )
            })()
          ) : null}
        </>
      ) : null}
    </div>
  )

  const askPanel =
    draftKey && selected ? (
      <AskAutomatisorPanel
        key={draftKey}
        open={askOpen}
        onClose={() => setAskOpen(false)}
        accountId={accountId}
        contextScope="account"
        topic={CHAT_TOPIC.REPLY_DRAFT}
        signal={chatKey}
        signalMeta={{
          projectId,
          enrollmentId: selected.id,
          replyBoxText: draft,
          replyBoxFor: draftKey,
          recipientName: selected.recipient_name || selected.recipient_email,
          campaignName: selected.campaignName,
        }}
        titleSuffix={`Reply to ${firstNameOf(selected.recipient_name, selected.recipient_email)}`}
        emptyText="Automatisor is writing the first draft. It will explain its choices here."
        inputPlaceholder="Ask why, or ask for a change (shorter, warmer, answer their question)…"
        markdownComponents={draftMarkdown}
        onAssistantReply={onAskReply}
      />
    ) : null

  const withAsk = (node) => (
    <>
      {node}
      {askPanel}
    </>
  )

  if (embedded) {
    return loading ? (
      <div className="campaign-thread__loading">
        <Spin size="small" />
        <Text type="secondary">Loading conversation…</Text>
      </div>
    ) : (
      withAsk(body)
    )
  }

  if (variant === 'page') {
    return loading ? (
      <div className="campaign-thread__loading campaign-thread__loading--page">
        <Spin />
        <Text type="secondary">Loading conversation…</Text>
      </div>
    ) : fitParent ? (
      withAsk(<div className="campaign-thread-surface campaign-thread-surface--fit">{body}</div>)
    ) : (
      withAsk(
        <Card className="campaign-thread-card campaign-thread-card--flat" variant="outlined">
          {body}
        </Card>,
      )
    )
  }

  return withAsk(
    <Card title="Conversation" loading={loading} className="campaign-thread-card">
      {body}
    </Card>,
  )
}

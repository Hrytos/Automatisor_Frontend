/**
 * The Discover chat, on the left of the map (opened by the chat button).
 *
 * - No conversation open: recent chats, and a box to start a new one.
 * - A conversation: like the old Discover chat. Each turn is the question (a
 *   bubble) and Discover's answer: its text, then its sites. The turn whose
 *   sites are on the map has the numbered rows. An answer from the sites we
 *   already have offers "Search for new warehouses". At the bottom: the
 *   follow-up box and the recent chats.
 *
 * The chat knows our sites (the map's) and the ones in view, so it answers
 * questions about them ("which are cold storage?") without a new search.
 * Clicking a row opens the same card as clicking its pin.
 */

import { useEffect, useRef, useState } from 'react'
import { Button, Input, Popover, Spin, Tag, Tooltip } from 'antd'
import {
  EnvironmentOutlined,
  HistoryOutlined,
  MenuFoldOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  SendOutlined,
} from '@ant-design/icons'

const PROGRESS_TEXT = {
  intent: 'Reading your question…',
  answering: 'Looking through facilities…',
  locating: 'Finding the area…',
  searching: 'Finding facilities…',
  verifying: 'Validating facilities…',
  widening: 'Searching a bit further…',
  researching: 'Finding facilities…',
  confirming: 'Validating facilities…',
  more: 'Finding more facilities…',
}

/** "Search for new warehouses" under an answer from our sites. Off for now. */
const SHOW_SEARCH_MORE = false

const EXAMPLES = [
  'Warehouses around Memphis',
  'Which of the sites in view are cold storage?',
  'Cold storage around Memphis',
]

function progressText(progress) {
  const detail = String(progress?.detail || '').trim()
  const phase = String(progress?.phase || '')
  // A background search: its step ("Validating facilities…"), else "Finding more facilities…".
  if (phase === 'more') return PROGRESS_TEXT[progress?.step] && progress.step !== 'intent' ? PROGRESS_TEXT[progress.step] : PROGRESS_TEXT.more
  // The map's "Find more warehouses" sends its own line ("Finding warehouses in 38118… 2 found").
  if (phase === 'searching' && detail.startsWith('Finding')) return detail
  // Only the step, never counts ("25 sites") or our own numbers.
  return PROGRESS_TEXT[phase] || 'Working…'
}

function Row({ index, name, address, aside, saved, active, onClick }) {
  return (
    <li>
      <button
        type="button"
        className={`discovery-list-row${active ? ' active' : ''}`}
        onClick={onClick}
        aria-current={active ? 'true' : undefined}
      >
        {index != null ? <span className="discovery-list-rank">{index}</span> : null}
        <span className="discovery-list-main">
          <span className="discovery-list-name">{name}</span>
          {address ? <span className="discovery-list-addr">{address}</span> : null}
          {saved ? (
            <Tag color="orange" className="discovery-list-tag">
              My facility
            </Tag>
          ) : null}
        </span>
        {aside ? <span className="discovery-list-aside">{aside}</span> : null}
      </button>
    </li>
  )
}

function AssistantBlock({ children }) {
  return (
    <div className="discovery-chat-assistant">
      <div className="discovery-chat-label">Discover</div>
      <div className="discovery-chat-bubble">{children}</div>
    </div>
  )
}

function Turn({ turn, more = null, onMap, isLast, busy, activeKey, keyOf, findOurSite, onOpenResult, onPickLocation, onRetry, onSearchMore }) {
  const result = turn.result || {}
  // A running "find more" lists its sites as they are found.
  const own =
    turn.status !== 'error' && (result.kind === 'sites' || result.kind === 'area') ? result.sites || [] : []
  // The background "find more sites" for this answer: its sites carry on the same list.
  const moreSites = more?.status === 'done' ? more.result?.sites || [] : []
  const sites = moreSites.length ? [...own, ...moreSites] : own
  return (
    <div className="discovery-chat-turn">
      {/* A background "find more sites" search was not asked by the user: no question bubble. */}
      <div className="discovery-chat-user">
        <div className="discovery-chat-user-inner">{turn.query}</div>
      </div>

      {turn.status === 'running' ? (
        <AssistantBlock>
          <div className="discovery-chat-progress">
            <Spin size="small" /> <span>{progressText(turn.progress)}</span>
          </div>
        </AssistantBlock>
      ) : null}

      {turn.status === 'error' ? (
        <AssistantBlock>
          <p className="discovery-chat-text discovery-chat-text--error">{turn.error}</p>
          <Button size="small" icon={<ReloadOutlined />} onClick={onRetry} style={{ marginTop: 8 }}>
            Try again
          </Button>
        </AssistantBlock>
      ) : null}

      {turn.status === 'done' ? (
        <AssistantBlock>
          {result.text ? (
            <p className="discovery-chat-text">
              {result.text}
              {/* The background search found more: the count above is only our own sites. */}
              {moreSites.length
                ? ` Found ${moreSites.length} more ${moreSites.length === 1 ? 'facility' : 'facilities'}.`
                : ''}
            </p>
          ) : null}
          {result.kind === 'choose' ? (
            <div className="discovery-list-picks">
              {(result.locations || []).map((loc) => (
                <button
                  key={loc}
                  type="button"
                  className="discovery-list-pick"
                  disabled={busy}
                  onClick={() => onPickLocation(loc)}
                >
                  <EnvironmentOutlined /> {loc}
                </button>
              ))}
            </div>
          ) : null}
          {/* Answered from the sites we have: a live search can find new ones. Only on the latest answer. */}
          {/* Hidden for now (the user's call, 2026-12-11): set SHOW_SEARCH_MORE to bring it back. */}
          {SHOW_SEARCH_MORE && isLast && result.searchMore?.query ? (
            <Button
              size="small"
              icon={<SearchOutlined />}
              className="discovery-chat-search-more"
              disabled={busy}
              onClick={() => onSearchMore(result.searchMore.query)}
            >
              Search for new warehouses
            </Button>
          ) : null}
        </AssistantBlock>
      ) : null}

      {sites.length ? (
        <ul className="discovery-list-rows discovery-chat-rows">
          {sites.map((site, i) => {
            const key = keyOf(site)
            const ours = findOurSite(site)
            return (
              <Row
                key={key}
                // Numbers match the pins, so only on the turn the map shows.
                index={onMap ? i + 1 : null}
                name={site.name}
                address={site.address}
                // Distance only: area searches carry a neighbourhood name ("Frayser"), which is not shown.
                aside={site.distanceMiles != null ? `${site.distanceMiles} mi` : ''}
                saved={Boolean(ours?.savedAt)}
                active={activeKey === key || Boolean(ours && activeKey === ours.siteId)}
                onClick={() => onOpenResult(site)}
              />
            )
          })}
        </ul>
      ) : null}
      {more?.status === 'running' ? (
        <div className="discovery-chat-more">
          <Spin size="small" /> <span>{progressText(more.progress)}</span>
        </div>
      ) : null}
      {/* The background search was never asked for: when it finds nothing or fails, say nothing. */}
    </div>
  )
}

function RecentChats({ recent, currentId, onOpen }) {
  if (!recent.length) return <div className="discovery-recent-empty">No previous chats yet.</div>
  return (
    <ul className="discovery-recent-list">
      {recent.map((r) => (
        <li key={r.id}>
          <button
            type="button"
            className={`discovery-recent-item${r.id === currentId ? ' active' : ''}`}
            onClick={() => onOpen(r.id)}
          >
            {r.running ? <Spin size="small" /> : <HistoryOutlined />}
            <span className="discovery-recent-label">{r.label}</span>
            {r.running ? (
              <span className="discovery-recent-sub">running</span>
            ) : r.followUps ? (
              <span className="discovery-recent-sub">
                +{r.followUps} follow-up{r.followUps === 1 ? '' : 's'}
              </span>
            ) : null}
          </button>
        </li>
      ))}
    </ul>
  )
}

export default function DiscoveryChatPanel({
  search,
  activeKey,
  keyOf,
  findOurSite,
  onOpenResult,
  onPickLocation,
  onRetry,
  onAsk,
  onSearchMore,
  onOpenRecent,
  onNewChat,
  onHide,
  // A click in the chat that is not on a row, button or link (closes the facility card).
  onBackgroundClick,
}) {
  const [draft, setDraft] = useState('')
  const [recentOpen, setRecentOpen] = useState(false)
  const bodyRef = useRef(null)
  const inChat = search.status !== 'idle'

  // A new question or answer: scroll the conversation to the bottom.
  const lastTurn = search.turns.at(-1)
  const scrollKey = `${search.turns.length}:${lastTurn?.status || ''}`
  useEffect(() => {
    if (!inChat) return
    const el = bodyRef.current
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }, [inChat, scrollKey])

  const send = (text = draft) => {
    const q = String(text || '').trim()
    if (!q || search.busy) return
    setDraft('')
    onAsk(q)
  }

  const openRecent = (id) => {
    setRecentOpen(false)
    onOpenRecent(id)
  }

  return (
    <section className="discovery-list" aria-label="Discover chat">
      <header className="discovery-list-head">
        <span className="discovery-list-title">{inChat ? search.title || 'Discover' : 'Discover chat'}</span>
        {inChat ? (
          <Tooltip title="New chat">
            <button type="button" className="discovery-list-icon" aria-label="New chat" onClick={onNewChat}>
              <PlusOutlined />
            </button>
          </Tooltip>
        ) : null}
        <Tooltip title="Hide chat">
          <button type="button" className="discovery-list-icon" aria-label="Hide chat" onClick={onHide}>
            <MenuFoldOutlined />
          </button>
        </Tooltip>
      </header>

      <div
        ref={bodyRef}
        className="discovery-list-body"
        onClick={(event) => {
          if (!event.target.closest('button, a, input, textarea')) onBackgroundClick?.()
        }}
      >
        {inChat ? (
          <div className="discovery-chat">
            {search.opening ? (
              <div className="discovery-list-note">
                <Spin size="small" /> <span>Opening your chat…</span>
              </div>
            ) : null}
            {search.openError ? (
              <div className="discovery-list-note discovery-list-note--error">{search.openError}</div>
            ) : null}
            {/* A "find more sites" shows inside the answer it belongs to, not as a message. */}
            {search.turns.filter((t) => !t.auto).map((turn, i, shown) => (
              <Turn
                key={turn.id}
                turn={turn}
                more={search.turns.find((t) => t.auto && t.parentId === turn.id) || null}
                onMap={turn.id === search.sitesTurnId}
                isLast={i === shown.length - 1}
                busy={search.busy}
                activeKey={activeKey}
                keyOf={keyOf}
                findOurSite={findOurSite}
                onOpenResult={onOpenResult}
                onPickLocation={onPickLocation}
                onRetry={onRetry}
                onSearchMore={onSearchMore}
              />
            ))}
          </div>
        ) : (
          <div className="discovery-chat-home">
            <p className="discovery-chat-intro">
              Ask about warehouses near a place, or about the sites on the map: which are cold storage, where a
              company has sites.
            </p>
            <div className="discovery-chat-examples">
              {EXAMPLES.map((q) => (
                <button key={q} type="button" className="discovery-list-pick" onClick={() => send(q)}>
                  {q}
                </button>
              ))}
            </div>
            <div className="discovery-chat-recent-head">
              <HistoryOutlined /> Recent chats
            </div>
            <RecentChats recent={search.recent} currentId="" onOpen={openRecent} />
          </div>
        )}
      </div>

      <div className="discovery-list-followup">
        <Input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onPressEnter={() => send()}
          placeholder={inChat ? 'Ask a follow-up, e.g. only cold storage' : 'Ask about warehouses…'}
          aria-label={inChat ? 'Ask a follow-up' : 'Ask Discover'}
          disabled={search.opening}
          suffix={
            <button
              type="button"
              className="discovery-list-icon"
              aria-label="Send"
              disabled={!draft.trim() || search.busy}
              onClick={() => send()}
            >
              <SendOutlined />
            </button>
          }
        />
        {inChat ? (
          <Popover
            open={recentOpen}
            onOpenChange={setRecentOpen}
            trigger="click"
            placement="topRight"
            title="Recent chats"
            content={<RecentChats recent={search.recent} currentId={search.sessionId} onOpen={openRecent} />}
          >
            <Tooltip title="Recent chats">
              <button type="button" className="discovery-list-icon discovery-list-history" aria-label="Recent chats">
                <HistoryOutlined />
              </button>
            </Tooltip>
          </Popover>
        ) : null}
      </div>
    </section>
  )
}


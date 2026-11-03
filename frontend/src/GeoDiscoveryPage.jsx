import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Button, Input, Modal, Spin, Tag, Tooltip, Typography, message } from 'antd'
import {
  CheckOutlined,
  EyeInvisibleOutlined,
  EyeOutlined,
  HistoryOutlined,
  PlusCircleOutlined,
  PlusOutlined,
} from '@ant-design/icons'
import { primaryTagStyle } from './tagStyles.js'
import AskButton from './AskButton.jsx'
import { runDiscoveryTurn } from './services/discovery/runTurn.js'
import { getSessionMessages, listDiscoverySessions } from './api/discoveryChat.js'
import { addDiscoverySiteToPortfolio } from './api/discoveryPortfolio.js'
import { turnsFromSessionMessages } from './lib/discoverySessionUi.js'
import { getGoogleMapsApiKey, loadGoogleMaps } from './lib/googleMaps.js'
import { getTeamPlanContext, hasFeature, refreshTeamPlanContext, formatAddFacilitySuccess } from './plans/index.js'
import { capture } from './lib/analytics.js'
import './GeoDiscoveryPage.css'

const { Text, Title } = Typography

const HISTORY_DEFAULT_LIMIT = 5

const EXAMPLE_CHIPS = [
  'Warehouses near 1300 E Anderson Ln, Austin, TX',
  'What are the warehouses around Atlanta?',
  '78752',
]

const iconBtnStyle = {
  border: 'none',
  background: 'none',
  padding: 4,
  cursor: 'pointer',
  display: 'inline-flex',
  alignItems: 'center',
  color: 'rgba(0,0,0,0.55)',
  fontSize: 18,
  borderRadius: 6,
}

/** The tags the relevance check can return, in the order we show them. */
const FACILITY_TYPE_LABELS = {
  distribution_center: 'Distribution center',
  fulfillment_center: 'Fulfillment center',
  cold_storage: 'Cold storage',
  cross_dock: 'Cross-dock',
  third_party_logistics: '3PL',
  warehouse: 'Warehouse',
}
const FACILITY_TYPE_ORDER = Object.keys(FACILITY_TYPE_LABELS)

function typesOf(site) {
  return Array.isArray(site?.facilityTypes)
    ? site.facilityTypes
    : Array.isArray(site?.facility_types)
      ? site.facility_types
      : []
}

function siteKey(site) {
  return (
    String(site.placeId || site.place_id || '').trim() ||
    `${String(site.name || '').toLowerCase().trim()}|${String(site.address || '').toLowerCase().trim()}`
  )
}

const PROGRESS_HINT = {
  locating: 'Finding the area…',
  searching: 'Searching nearby…',
  verifying: 'Verifying sites…',
  widening: 'Searching a bit further…',
  researching: 'Researching the area…',
  confirming: 'Confirming on the map…',
}

function progressStatusText(phase, detail) {
  const d = String(detail || '').trim()
  if (d && !/^(intent|starting)$/i.test(String(phase || ''))) {
    const first = d.charAt(0).toUpperCase() + d.slice(1)
    return first.endsWith('…') ? first : `${first}…`
  }
  return PROGRESS_HINT[phase] || ''
}

function isEarlyProgress(phase) {
  const p = String(phase || '').toLowerCase()
  return !p || p === 'starting' || p === 'intent'
}

function DiscoveryTurnLoading({ phase, detail }) {
  const status = progressStatusText(phase, detail)
  const early = isEarlyProgress(phase)

  return (
    <div className="geo-discovery-loading" aria-live="polite">
      <Spin size="small" />
      {!early && status ? <span className="geo-discovery-loading-text">{status}</span> : null}
    </div>
  )
}

function DiscoveryUserBubble({ children }) {
  return (
    <div className="geo-discovery-user-bubble">
      <div className="geo-discovery-user-bubble-inner">{children}</div>
    </div>
  )
}

function DiscoveryAssistantBlock({ children, compact = false }) {
  return (
    <div className="geo-discovery-assistant-wrap">
      <div className="geo-discovery-assistant-label">Discover</div>
      <div className={compact ? 'geo-discovery-assistant-bubble geo-discovery-assistant-bubble--compact' : 'geo-discovery-assistant-bubble'}>
        {children}
      </div>
    </div>
  )
}

function DiscoveryRecentChats({ sessions, sessionId, loading, busy, onSelectSession }) {
  return (
    <div className="geo-discovery-recent-chats" aria-label="Recent chats">
      <div className="geo-discovery-history-head">
        <Text strong>Recent chats</Text>
      </div>
      {loading ? (
        <div style={{ padding: 16, textAlign: 'center' }}>
          <Spin size="small" />
        </div>
      ) : sessions.length === 0 ? (
        <Text type="secondary" style={{ display: 'block', padding: '8px 12px' }}>
          No previous chats yet.
        </Text>
      ) : (
        sessions.map((session) => (
          <button
            key={session.sessionId}
            type="button"
            className={`geo-discovery-history-item${session.sessionId === sessionId ? ' active' : ''}`}
            onClick={() => onSelectSession(session)}
            disabled={busy}
          >
            <Text style={{ display: 'block' }} ellipsis>
              {session.displayLabel}
            </Text>
            <Text type="secondary" style={{ fontSize: 11 }}>
              {session.sessionId === sessionId ? 'Current · ' : ''}
              {session.updatedAt ? new Date(session.updatedAt).toLocaleString() : ''}
              {session.turns != null ? ` · ${session.turns} messages` : ''}
            </Text>
          </button>
        ))
      )}
    </div>
  )
}

function DiscoveryComposer({
  query,
  busy,
  onChange,
  onSubmit,
  autoFocus,
  compact = false,
  composerRef,
  onHistoryIconClick,
  historyIconActive = false,
  onNewChat,
  isFreshChat = false,
  historyIconTitle = 'History',
}) {
  const submit = () => {
    const q = query.trim()
    if (!q || busy) return
    onSubmit(q)
  }

  const iconDisabled = busy

  return (
    <div className="geo-discovery-composer-wrap" ref={composerRef}>
      <div className="ask-automatisor-input-box geo-discovery-composer-box">
        <textarea
          className="ask-automatisor-textarea geo-discovery-composer-textarea"
          placeholder="Discover facilities near an address, city, or ZIP…"
          value={query}
          disabled={busy}
          autoFocus={autoFocus}
          rows={compact ? 2 : 3}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              submit()
            }
          }}
        />
        <div className="ask-automatisor-input-footer geo-discovery-input-footer">
          <div className="geo-discovery-composer-tools">
            <Tooltip title={historyIconTitle}>
              <button
                type="button"
                style={{
                  ...iconBtnStyle,
                  cursor: iconDisabled ? 'not-allowed' : 'pointer',
                  opacity: iconDisabled ? 0.5 : 1,
                  color: historyIconActive ? 'rgba(0,0,0,0.85)' : iconBtnStyle.color,
                }}
                aria-label={historyIconTitle}
                disabled={iconDisabled}
                onClick={onHistoryIconClick}
              >
                <HistoryOutlined />
              </button>
            </Tooltip>
            {!isFreshChat ? (
              <Tooltip title="New chat">
                <button
                  type="button"
                  style={{
                    ...iconBtnStyle,
                    cursor: iconDisabled ? 'not-allowed' : 'pointer',
                    opacity: iconDisabled ? 0.5 : 1,
                  }}
                  aria-label="New chat"
                  disabled={iconDisabled}
                  onClick={onNewChat}
                >
                  <PlusCircleOutlined />
                </button>
              </Tooltip>
            ) : null}
          </div>
          <AskButton trackEvent="" onClick={submit} disabled={busy || !query.trim()} />
        </div>
      </div>
    </div>
  )
}

function GeoDiscoveryPage({ isActive = true }) {
  const [entitled, setEntitled] = useState(null)
  const [sessionId, setSessionId] = useState('')
  const [turns, setTurns] = useState([])
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(null)
  const [query, setQuery] = useState('')
  const [shortlisted, setShortlisted] = useState(() => new Set())
  const [activeCardKey, setActiveCardKey] = useState('')
  const [domainModal, setDomainModal] = useState(null)
  const [domainDraft, setDomainDraft] = useState('')
  const [addingSiteKey, setAddingSiteKey] = useState('')
  const [expandedReasons, setExpandedReasons] = useState(() => new Set())
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [sessions, setSessions] = useState([])

  const mapNodeRef = useRef(null)
  const mapRef = useRef(null)
  const markersRef = useRef([])
  const infoRef = useRef(null)
  const cardRefsRef = useRef(new Map())
  const scrollRef = useRef(null)
  const composerRef = useRef(null)

  const hasThread = turns.length > 0
  const isFreshChat = !sessionId && turns.length === 0
  const recentSessions = useMemo(() => sessions.slice(0, HISTORY_DEFAULT_LIMIT), [sessions])

  const clearMap = useCallback(() => {
    markersRef.current.forEach((m) => m.setMap(null))
    markersRef.current = []
    mapRef.current = null
    infoRef.current = null
  }, [])

  const resetToNewChat = useCallback(() => {
    clearMap()
    setSessionId('')
    setTurns([])
    setQuery('')
    setExpandedReasons(new Set())
    setActiveCardKey('')
    setHistoryOpen(false)
  }, [clearMap])

  const refreshSessions = useCallback(async () => {
    const list = await listDiscoverySessions()
    setSessions(list)
    return list
  }, [])

  useEffect(() => {
    if (!isActive || entitled !== true) return undefined
    let cancelled = false
    setHistoryLoading(true)
    refreshSessions()
      .catch((err) => {
        if (!cancelled) message.error(err.message || 'Could not load chat history.')
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [isActive, entitled, refreshSessions])

  const handleHistoryIcon = useCallback(async () => {
    if (busy) return
    if (!hasThread) {
      setHistoryLoading(true)
      try {
        await refreshSessions()
      } catch (err) {
        message.error(err.message || 'Could not load chat history.')
      } finally {
        setHistoryLoading(false)
      }
      return
    }
    const next = !historyOpen
    setHistoryOpen(next)
    if (!next) return
    setHistoryLoading(true)
    try {
      await refreshSessions()
    } catch (err) {
      message.error(err.message || 'Could not load chat history.')
      setHistoryOpen(false)
    } finally {
      setHistoryLoading(false)
    }
  }, [busy, hasThread, historyOpen, refreshSessions])

  const handleNewChat = useCallback(() => {
    if (busy) return
    resetToNewChat()
    capture('discovery new chat')
  }, [busy, resetToNewChat])

  const handleSelectSession = useCallback(
    async (session) => {
      if (!session?.sessionId || busy) return
      if (session.sessionId === sessionId) {
        setHistoryOpen(false)
        return
      }
      setHistoryOpen(false)
      setHistoryLoading(true)
      try {
        const messages = await getSessionMessages(session.sessionId)
        clearMap()
        setSessionId(session.sessionId)
        setTurns(turnsFromSessionMessages(messages))
        setQuery('')
        setExpandedReasons(new Set())
        setActiveCardKey('')
        capture('discovery session opened', { has_messages: messages.length > 0 })
      } catch (err) {
        message.error(err.message || 'Could not load conversation.')
      } finally {
        setHistoryLoading(false)
      }
    },
    [busy, sessionId, clearMap],
  )

  const recentChatsProps = {
    sessions: recentSessions,
    sessionId,
    loading: historyLoading,
    busy,
    onSelectSession: handleSelectSession,
  }

  const composerProps = {
    composerRef,
    busy,
    onHistoryIconClick: handleHistoryIcon,
    onNewChat: handleNewChat,
    isFreshChat,
    historyIconTitle: hasThread ? 'Show recent chats' : 'Refresh recent chats',
    historyIconActive: hasThread && historyOpen,
  }

  const latestGeoSites = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const t = turns[i]
      if (t.status === 'done' && (t.result?.kind === 'sites' || t.result?.kind === 'area')) {
        return t.result.sites || []
      }
    }
    return null
  }, [turns])


  const showMapStrip =
    latestGeoSites != null &&
    latestGeoSites.some((s) => typeof s.lat === 'number' && typeof s.lng === 'number')

  /** Geo searches can take a while — hide chat bubbles until map + results land. */
  const awaitingGeoResults = busy && !showMapStrip

  const loadingProgress = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      if (turns[i].status === 'loading') {
        return turns[i].progress || progress
      }
    }
    return progress
  }, [turns, progress])

  useEffect(() => {
    if (!isActive) return undefined
    let cancelled = false
    getTeamPlanContext()
      .then((ctx) => {
        if (!cancelled) setEntitled(hasFeature(ctx.entitlements, 'discover_geo'))
      })
      .catch(() => {
        if (!cancelled) setEntitled(true)
      })
    return () => {
      cancelled = true
    }
  }, [isActive])

  const showOnMap = useCallback(async (sites) => {
    const pins = (sites || []).filter((s) => typeof s.lat === 'number' && typeof s.lng === 'number')
    if (!pins.length || !mapNodeRef.current) return

    let google
    try {
      google = await loadGoogleMaps()
    } catch {
      return
    }

    const mapsLib = await google.maps.importLibrary('maps')
    const MapCtor = mapsLib.Map || google.maps.Map
    const MarkerCtor = google.maps.Marker

    if (!mapRef.current) {
      mapRef.current = new MapCtor(mapNodeRef.current, {
        mapTypeControl: false,
        streetViewControl: false,
        fullscreenControl: true,
      })
      infoRef.current = new google.maps.InfoWindow()
    }

    markersRef.current.forEach((m) => m.setMap(null))
    markersRef.current = []

    const bounds = new google.maps.LatLngBounds()
    let key
    try {
      key = getGoogleMapsApiKey()
    } catch {
      key = ''
    }

    pins.forEach((site, i) => {
      const position = { lat: site.lat, lng: site.lng }
      const marker = new MarkerCtor({
        map: mapRef.current,
        position,
        label: { text: String(i + 1), color: '#fff', fontSize: '12px', fontWeight: '600' },
        title: site.name,
      })
      marker.addListener('click', () => {
        const k = siteKey(site)
        setActiveCardKey(k)
        cardRefsRef.current.get(k)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
        if (infoRef.current) {
          const photo = site.photoName
            ? `<img src="https://places.googleapis.com/v1/${encodeURI(site.photoName)}/media?maxWidthPx=480&key=${encodeURIComponent(key)}" alt="" style="width:100%;height:120px;object-fit:cover;border-radius:6px;margin-bottom:7px" />`
            : ''
          infoRef.current.setContent(
            `<div style="font:14px system-ui,sans-serif;max-width:220px">${photo}<strong>${site.name}</strong><br/>${site.address}</div>`,
          )
          infoRef.current.open({ map: mapRef.current, anchor: marker })
        }
      })
      markersRef.current.push(marker)
      bounds.extend(position)
    })

    mapRef.current.fitBounds(bounds, 48)
    google.maps.event.trigger(mapRef.current, 'resize')
    mapRef.current.fitBounds(bounds, 48)
  }, [])

  useEffect(() => {
    if (!isActive || !showMapStrip || !latestGeoSites?.length) return undefined

    const refs = new Map()
    latestGeoSites.forEach((site) => refs.set(siteKey(site), null))
    cardRefsRef.current = refs

    const id = requestAnimationFrame(() => {
      showOnMap(latestGeoSites)
    })
    return () => cancelAnimationFrame(id)
  }, [isActive, showMapStrip, latestGeoSites, showOnMap])

  useEffect(() => {
    if (!isActive || !mapRef.current || !showMapStrip) return undefined
    let google
    loadGoogleMaps()
      .then((g) => {
        google = g
        if (mapRef.current) {
          google.maps.event.trigger(mapRef.current, 'resize')
        }
      })
      .catch(() => {})
    return undefined
  }, [isActive, showMapStrip])

  const ask = useCallback(
    async (text, addressOverride = '') => {
      const q = String(text || '').trim()
      if (!q || busy) return

      setBusy(true)
      setProgress({ phase: 'starting', detail: '' })
      const turnId = `${Date.now()}-${Math.random()}`
      setTurns((prev) => [...prev, { id: turnId, query: q, status: 'loading', progress: null, result: null }])

      capture('discovery search started', { has_session: Boolean(sessionId) })

      try {
        const result = await runDiscoveryTurn({
          sessionId,
          query: q,
          addressOverride,
          onProgress: (p) => {
            setProgress(p)
            setTurns((prev) => prev.map((t) => (t.id === turnId ? { ...t, progress: p } : t)))
          },
        })
        if (result.sessionId) setSessionId(result.sessionId)
        setTurns((prev) => prev.map((t) => (t.id === turnId ? { ...t, status: 'done', result } : t)))
      } catch (err) {
        console.error('[discovery]', err)
        setTurns((prev) =>
          prev.map((t) =>
            t.id === turnId
              ? { ...t, status: 'error', error: err.message || 'Something went wrong. Try again?' }
              : t,
          ),
        )
      } finally {
        setBusy(false)
        setProgress(null)
        requestAnimationFrame(() => {
          scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' })
        })
      }
    },
    [busy, sessionId],
  )

  const submitQuery = useCallback(
    (text) => {
      setQuery('')
      ask(text)
    },
    [ask],
  )

  const toggleReason = (key) => {
    setExpandedReasons((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const addSite = async (site, domainOverride = '') => {
    const key = siteKey(site)
    setAddingSiteKey(key)
    try {
      const result = await addDiscoverySiteToPortfolio(site, { domainOverride })
      const plan = await refreshTeamPlanContext()
      message.success(
        formatAddFacilitySuccess(plan, {
          accountId: result?.accountId,
          siteId: result?.facilityKey,
          status: result?.status,
        }),
        8,
      )
      setShortlisted((prev) => new Set(prev).add(siteKey(site)))
      capture('discovery site added')
      setDomainModal(null)
      setDomainDraft('')
    } catch (err) {
      if (!domainOverride && /website|domain/i.test(String(err.message || ''))) {
        setDomainModal({ site })
        setDomainDraft('')
      } else {
        message.error(err.message || 'Could not add facility')
      }
    } finally {
      setAddingSiteKey((current) => (current === key ? '' : current))
    }
  }

  const renderSites = (data, turnId) => {
    const sites = data.sites || []

    return (
      <>
        <div className="geo-discovery-cards">
          {sites.map((site, index) => {
            const key = siteKey(site)
            const done = shortlisted.has(key)
            const reasonOpen = expandedReasons.has(key)
            return (
              <div
                key={`${turnId}-${key}`}
                className={`geo-discovery-card${activeCardKey === key ? ' active' : ''}`}
                ref={(el) => {
                  if (el) cardRefsRef.current.set(key, el)
                }}
                onClick={() => setActiveCardKey(key)}
              >
                <div className="geo-discovery-rank">{index + 1}</div>
                <div className="geo-discovery-card-main">
                  <div className="geo-discovery-card-name">{site.name}</div>
                  <div className="geo-discovery-card-addr">{site.address}</div>
                  {typesOf(site).length ? (
                    <div className="geo-discovery-card-types">
                      {FACILITY_TYPE_ORDER.filter((t) => typesOf(site).includes(t)).map((t) => (
                        <span key={t} className="geo-discovery-type">
                          {FACILITY_TYPE_LABELS[t]}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  {site.reason && reasonOpen ? (
                    <div className="geo-discovery-card-why">{site.reason}</div>
                  ) : null}
                  {done ? (
                    <Tag icon={<CheckOutlined />} style={{ ...primaryTagStyle, marginTop: 9 }}>
                      In Facilities
                    </Tag>
                  ) : (
                    <Button
                      type="primary"
                      size="small"
                      icon={<PlusOutlined />}
                      loading={addingSiteKey === key}
                      style={{ marginTop: 9 }}
                      onClick={(e) => {
                        e.stopPropagation()
                        addSite(site)
                      }}
                    >
                      Add to Facilities
                    </Button>
                  )}
                </div>
                <div className="geo-discovery-card-aside">
                  {site.reason ? (
                    <button
                      type="button"
                      className="geo-discovery-reason-toggle"
                      title={reasonOpen ? 'Hide details' : 'Show details'}
                      aria-label={reasonOpen ? 'Hide details' : 'Show details'}
                      aria-expanded={reasonOpen}
                      onClick={(e) => {
                        e.stopPropagation()
                        toggleReason(key)
                      }}
                    >
                      {reasonOpen ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                    </button>
                  ) : (
                    <span className="geo-discovery-reason-toggle-spacer" aria-hidden />
                  )}
                  <div className="geo-discovery-dist">
                    {site.distanceMiles != null ? `${site.distanceMiles} mi` : site.submarket || ''}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      </>
    )
  }

  const renderTurn = (turn) => {
    const hasSiteResults =
      turn.status === 'done' && (turn.result?.kind === 'sites' || turn.result?.kind === 'area')

    return (
      <div key={turn.id} className="geo-discovery-turn-block">
        <DiscoveryUserBubble>{turn.query}</DiscoveryUserBubble>

        {turn.status === 'loading' ? (
          <DiscoveryTurnLoading
            phase={turn.progress?.phase || progress?.phase}
            detail={turn.progress?.detail || progress?.detail}
          />
        ) : null}

        {turn.status === 'error' ? (
          <DiscoveryAssistantBlock compact>
            <Text type="danger">{turn.error}</Text>
          </DiscoveryAssistantBlock>
        ) : null}

        {turn.status === 'done' && turn.result?.kind === 'choose' ? (
          <DiscoveryAssistantBlock>
            {turn.result.text ? <p className="geo-discovery-assistant-text">{turn.result.text}</p> : null}
            <div className="geo-discovery-pick-row">
              {(turn.result.locations || []).map((loc, i) => (
                <button
                  key={loc}
                  type="button"
                  className="geo-discovery-pick"
                  disabled={busy}
                  onClick={() => ask(loc, loc)}
                >
                  <span className="geo-discovery-pick-num">{i + 1}</span>
                  {loc}
                </button>
              ))}
            </div>
          </DiscoveryAssistantBlock>
        ) : null}

        {turn.status === 'done' && hasSiteResults ? (
          <div className="geo-discovery-assistant-wrap">
            <div className="geo-discovery-assistant-label">Discover</div>
            {turn.result.text ? (
              <div className="geo-discovery-assistant-bubble">
                <p className="geo-discovery-assistant-text">{turn.result.text}</p>
              </div>
            ) : null}
            <div className="geo-discovery-assistant-results">{renderSites(turn.result, turn.id)}</div>
          </div>
        ) : null}

        {turn.status === 'done' &&
        turn.result?.text &&
        !hasSiteResults &&
        turn.result?.kind !== 'choose' ? (
          <DiscoveryAssistantBlock>
            <p className="geo-discovery-assistant-text">{turn.result.text}</p>
          </DiscoveryAssistantBlock>
        ) : null}
      </div>
    )
  }

  if (entitled === false) {
    return (
      <Alert
        type="info"
        showIcon
        title="Discover is not on your plan"
        description="Find warehouse sites near a location is not enabled for this team."
      />
    )
  }

  if (entitled === null) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', padding: 48 }}>
        <Spin />
      </div>
    )
  }

  return (
    <div className={`geo-discovery-root${hasThread ? ' geo-discovery-root--thread' : ''}`}>
      <div
        className={
          hasThread ? 'geo-discovery-expanded' : 'ask-automatisor-page geo-discovery-idle'
        }
        style={hasThread ? { flex: 1, minHeight: 0 } : undefined}
      >
        <div
          className={
            hasThread ? 'geo-discovery-main geo-discovery-main--thread' : 'geo-discovery-idle-inner'
          }
        >
          {!hasThread ? (
            <>
              <Title level={1} style={{ marginBottom: 16 }}>
                Discover
              </Title>
              <Text
                style={{
                  display: 'block',
                  marginBottom: 32,
                  color: 'rgba(0,0,0,0.65)',
                }}
              >
                Find warehouse and distribution sites near a location. Describe where to search, then add promising
                facilities to your portfolio.
              </Text>
              <div className="geo-discovery-chips">
                {EXAMPLE_CHIPS.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    className="geo-discovery-chip"
                    disabled={busy}
                    onClick={() => ask(chip)}
                  >
                    {chip}
                  </button>
                ))}
              </div>
              <div className="geo-discovery-idle-composer-block">
                <DiscoveryComposer
                  query={query}
                  busy={busy}
                  onChange={setQuery}
                  onSubmit={submitQuery}
                  autoFocus
                  {...composerProps}
                />
                <DiscoveryRecentChats {...recentChatsProps} />
              </div>
            </>
          ) : (
            <>
              <Title level={3} className="geo-discovery-thread-title" style={{ marginTop: 0 }}>
                Discover
              </Title>
              <div
                className={`geo-discovery-thread-split${
                  showMapStrip ? ' geo-discovery-thread-split--with-map' : ''
                }`}
              >
                <div className="geo-discovery-chat-column">
                  <div
                    ref={scrollRef}
                    className={`geo-discovery-scroll${
                      awaitingGeoResults ? ' geo-discovery-scroll--loading' : ''
                    }`}
                  >
                    {awaitingGeoResults ? (
                      <div className="geo-discovery-loading-panel">
                        <DiscoveryTurnLoading
                          phase={loadingProgress?.phase}
                          detail={loadingProgress?.detail}
                        />
                      </div>
                    ) : (
                      <div className="geo-discovery-messages">{turns.map(renderTurn)}</div>
                    )}
                  </div>
                  <div className="geo-discovery-composer-foot">
                    <DiscoveryComposer
                      query={query}
                      busy={busy}
                      compact
                      onChange={setQuery}
                      onSubmit={submitQuery}
                      {...composerProps}
                    />
                    {historyOpen ? <DiscoveryRecentChats {...recentChatsProps} /> : null}
                  </div>
                </div>
                {showMapStrip ? (
                  <div className="geo-discovery-map-column">
                    <div className="geo-discovery-map-compact geo-discovery-map-pane">
                      <div ref={mapNodeRef} className="geo-discovery-map" />
                    </div>
                  </div>
                ) : null}
              </div>
            </>
          )}
        </div>
      </div>
      <Modal title="Company website" open={!!domainModal} onCancel={() => setDomainModal(null)} footer={null}>
        <Text style={{ display: 'block', marginBottom: 12 }}>
          We need a domain to add <strong>{domainModal?.site?.name}</strong> to your portfolio.
        </Text>
        <Input
          placeholder="example.com"
          value={domainDraft}
          onChange={(e) => setDomainDraft(e.target.value)}
          style={{ marginBottom: 16 }}
        />
        <Button
          type="primary"
          loading={!!domainModal && addingSiteKey === siteKey(domainModal.site)}
          disabled={!domainDraft.trim()}
          onClick={() => domainModal && addSite(domainModal.site, domainDraft.trim())}
        >
          Add to Facilities
        </Button>
      </Modal>
    </div>
  )
}

export default GeoDiscoveryPage

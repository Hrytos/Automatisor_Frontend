/**
 * The Discover chat's conversations.
 *
 * Works like the old Discover chat (services/discovery/runTurn.js): each
 * question is a turn in a discovery chat session, saved with the session, and
 * earlier turns go along as context.
 *
 * Several conversations can be open at once, one of them shown. A question
 * keeps running in its own conversation when the user starts a new chat, opens
 * a recent one or hides the chat; its answer lands there. "Find more
 * warehouses" is a conversation too (startTask): its sites appear in it as they
 * are found, and it is saved as a session when it ends.
 *
 * Results:
 *   kind 'sites' | 'area'  → result.sites, drawn as numbered pins and listed.
 *   kind 'choose'          → result.locations: the query named several places; pick one.
 *   kind 'message'         → result.text: nothing to show.
 *
 * Recent chats are this user's saved discovery sessions, plus conversations of
 * this visit that are still running. Opening a saved one shows its stored
 * results without searching again.
 */

import { useCallback, useEffect, useRef, useState, useMemo } from 'react'
import { runDiscoveryTurn, saveDiscoveryTurn } from '../../services/discovery/runTurn.js'
import { getSessionMessages, listDiscoverySessions } from '../../api/discoveryChat.js'
import { turnsFromSessionMessages } from '../../lib/discoverySessionUi.js'
import { capture } from '../../lib/analytics.js'

const MAX_RECENT = 8
// New sites a background "find more sites" search looks for.
const FIND_MORE_LIMIT = 10
const LOCAL_PREFIX = 'local:'

let seq = 0
const newId = (kind) => `${kind}-${Date.now()}-${(seq += 1)}`
const emptyConvo = (key) => ({ key, sessionId: '', turns: [], opening: false, openError: '' })
const isRunning = (convo) => Boolean(convo?.opening || convo?.turns.some((t) => t.status === 'running'))
/** An answer from our own sites that names a place: more can be found there in the background. */
const wantsMoreSites = (result) =>
  result?.source === 'ours' && result.kind === 'sites' && result.sites?.length > 0 && Boolean(result.searchMore?.query)
/** The id a conversation has in the recent list: its session, or a local id until it is saved. */
const convoId = (convo) => convo.sessionId || `${LOCAL_PREFIX}${convo.key}`

/**
 * `getContext()` returns (or resolves to) { sites, viewSites, viewPlace }: the
 * sites we know, the ones in the map view, and the place at the map centre.
 * Read when each question is sent.
 */
export function useDiscoverySearch({ isActive = true, getContext } = {}) {
  const getContextRef = useRef(getContext)
  getContextRef.current = getContext

  // key -> { key, sessionId, turns, opening, openError }. Turns: { id, query, status, progress, result, error }.
  const [convos, setConvos] = useState({})
  const convosRef = useRef(convos)
  convosRef.current = convos
  const [activeKey, setActiveKeyState] = useState(() => newId('chat'))
  const activeKeyRef = useRef(activeKey)
  const setActiveKey = (key) => {
    activeKeyRef.current = key
    setActiveKeyState(key)
  }
  // Saved sessions: [{ sessionId, label, followUps }], newest first.
  const [saved, setSaved] = useState([])

  const refreshRecent = useCallback(async () => {
    try {
      const sessions = await listDiscoverySessions()
      setSaved(
        sessions
          .filter((s) => s.turns > 0 && !s.archived && s.firstQuery)
          .slice(0, MAX_RECENT)
          .map((s) => ({
            sessionId: s.sessionId,
            label: s.firstQuery,
            // Each turn is a question and an answer.
            followUps: Math.max(0, Math.floor(s.turns / 2) - 1),
          })),
      )
    } catch (err) {
      console.warn('[discovery] could not load recent chats', err)
    }
  }, [])

  useEffect(() => {
    if (isActive) refreshRecent()
  }, [isActive, refreshRecent])

  // The ref changes at once, not when React gets to the update: the background "find more
  // sites" starts right after an answer and must see that answer's session id, or it saves
  // its sites to a new chat of its own.
  const updateConvo = (key, fn) => {
    const next = fn(convosRef.current[key] || emptyConvo(key))
    convosRef.current = { ...convosRef.current, [key]: next }
    setConvos(convosRef.current)
  }
  const patchTurn = (key, id, patch) =>
    updateConvo(key, (c) => ({ ...c, turns: c.turns.map((t) => (t.id === id ? { ...t, ...patch } : t)) }))

  /** A new, empty conversation is shown. The one before stays (and keeps running) when it has turns. */
  const startConvo = () => {
    const key = newId('chat')
    setConvos((prev) => {
      const next = Object.fromEntries(Object.entries(prev).filter(([, c]) => c.turns.length || c.opening))
      next[key] = emptyConvo(key)
      convosRef.current = next
      return next
    })
    setActiveKey(key)
    return key
  }

  /**
   * After an answer from our own sites: look for up to FIND_MORE_LIMIT new sites in the same
   * place, in the background. It shows as "Finding more sites…" under that answer, the user can
   * keep asking meanwhile, and its sites join the answer's on the map. Once per place per chat.
   */
  const findMoreSites = async (key, parentId, parentResult, context) => {
    const query = parentResult.searchMore.query
    const convo = convosRef.current[key]
    const sessionId = parentResult.sessionId || convo?.sessionId || ''
    if (!convo || convo.turns.some((t) => t.auto && t.query === query)) return
    const id = newId('turn')
    updateConvo(key, (c) => ({
      ...c,
      turns: [
        ...c.turns,
        { id, query, auto: true, parentId, status: 'running', progress: { phase: 'more' }, result: null, error: '' },
      ],
    }))
    capture('discovery find more sites started', { from: 'answer from our sites' })
    try {
      const result = await runDiscoveryTurn({
        sessionId,
        query,
        forceSearch: true,
        limit: FIND_MORE_LIMIT,
        auto: true,
        context,
        onProgress: (progress) => patchTurn(key, id, { progress: { ...progress, step: progress?.phase, phase: 'more' } }),
      })
      patchTurn(key, id, { status: 'done', progress: null, result })
      capture('discovery find more sites finished', { sites: result.sites?.length || 0 })
    } catch (err) {
      console.warn('[discovery] find more sites', err)
      patchTurn(key, id, {
        status: 'done',
        progress: null,
        result: { kind: 'message', text: 'I could not search for more sites this time.' },
      })
    }
  }

  /**
   * Ask. A new conversation when `fresh` (the search bar), else a follow-up in
   * the shown one. `address` is set when the user picked one of several places.
   * `forceSearch` skips our own sites and runs the live search.
   */
  const run = useCallback(
    async (text, { address = '', fresh = false, forceSearch = false } = {}) => {
      const query = String(text || '').trim()
      if (!query) return
      const key = fresh ? startConvo() : activeKeyRef.current
      const sessionId = fresh ? '' : convosRef.current[key]?.sessionId || ''
      const id = newId('turn')
      const turn = { id, query: address || query, forceSearch, address, status: 'running', progress: { phase: 'intent' }, result: null, error: '' }
      // A question still running is replaced; a background "find more sites" search keeps going.
      updateConvo(key, (c) => ({
        ...c,
        openError: '',
        turns: [...c.turns.filter((t) => t.status !== 'running' || t.auto), turn],
      }))
      capture('discovery search started', {
        from: fresh ? 'search bar' : 'follow-up box',
        follow_up: Boolean(sessionId),
        picked_location: Boolean(address),
      })
      try {
        const context = (await getContextRef.current?.()) || {}
        const result = await runDiscoveryTurn({
          sessionId,
          query,
          addressOverride: address,
          forceSearch,
          context,
          onProgress: (progress) => patchTurn(key, id, { progress }),
        })
        updateConvo(key, (c) => ({
          ...c,
          sessionId: result.sessionId || c.sessionId,
          turns: c.turns.map((t) => (t.id === id ? { ...t, status: 'done', progress: null, result } : t)),
        }))
        capture('discovery search finished', { kind: result.kind, sites: result.sites?.length || 0 })
        refreshRecent()
        if (!forceSearch && wantsMoreSites(result)) findMoreSites(key, id, result, context)
      } catch (err) {
        console.error('[discovery search]', err)
        patchTurn(key, id, { status: 'error', progress: null, error: err.message || 'Something went wrong. Try again?' })
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [refreshRecent],
  )

  /** Ask the failed last question of the shown conversation again, in place. */
  const retry = useCallback(() => {
    const key = activeKeyRef.current
    const convo = convosRef.current[key]
    const last = convo?.turns.filter((t) => !t.auto).at(-1)
    if (!last || last.status !== 'error') return
    const fresh = convo.turns.filter((t) => !t.auto).length === 1 && !convo.sessionId
    updateConvo(key, (c) => ({ ...c, turns: c.turns.filter((t) => t.id !== last.id) }))
    run(last.query, { fresh, forceSearch: Boolean(last.forceSearch), address: last.address || '' })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run])

  /**
   * Show a conversation from the recent list: one of this visit (still running,
   * or already open) as it is, else a saved session loaded without searching again.
   */
  const open = useCallback(async (id) => {
    if (!id) return
    const local = Object.values(convosRef.current).find((c) => convoId(c) === id || c.sessionId === id)
    if (local) {
      setActiveKey(local.key)
      return
    }
    const key = newId('chat')
    updateConvo(key, () => ({ ...emptyConvo(key), sessionId: id, opening: true }))
    setActiveKey(key)
    try {
      const turns = turnsFromSessionMessages(await getSessionMessages(id))
      updateConvo(key, (c) => ({
        ...c,
        opening: false,
        turns: turns.map((t, i) => ({
          ...t,
          result: t.result || { kind: 'message', text: 'No saved answer.' },
          // A saved "find more sites" belongs to the answer before it.
          ...(t.auto && i > 0 ? { parentId: turns[i - 1].id } : {}),
        })),
      }))
      capture('discovery search reopened', { turns: turns.length })
    } catch (err) {
      updateConvo(key, (c) => ({ ...c, opening: false, openError: err.message || 'Could not open that chat.' }))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** New chat: an empty conversation; any running one goes on in the background. */
  const clear = useCallback(() => {
    startConvo()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /**
   * A conversation for background work that is not a question ("Find more
   * warehouses"). It is shown at once with one running turn. The caller moves
   * it on: progress(detail), addSite(site), finish(text), fail(message).
   * finish saves it as a session, so it is in the recent chats.
   */
  const startTask = useCallback(
    (query) => {
      const key = startConvo()
      const id = newId('turn')
      updateConvo(key, (c) => ({
        ...c,
        turns: [
          {
            id,
            query,
            // Started in this visit: the map stays where the user looks (a reopened one fits its pins).
            live: true,
            status: 'running',
            progress: { phase: 'searching', detail: '' },
            result: { kind: 'sites', source: 'find_more', sites: [], text: '' },
            error: '',
          },
        ],
      }))
      const turnOf = () => convosRef.current[key]?.turns.find((t) => t.id === id)
      const patchResult = (patch) => {
        const t = turnOf()
        if (t) patchTurn(key, id, { result: { ...t.result, ...patch } })
      }
      return {
        progress: (detail) => patchTurn(key, id, { progress: { phase: 'searching', detail } }),
        addSite: (site) => patchResult({ sites: [...(turnOf()?.result.sites || []), site] }),
        finish: async (text) => {
          const t = turnOf()
          const result = { ...(t?.result || { kind: 'sites', source: 'find_more', sites: [] }), text }
          if (!result.sites.length) result.kind = 'message'
          patchTurn(key, id, { status: 'done', progress: null, result })
          try {
            const { sessionId } = await saveDiscoveryTurn({ query, result })
            updateConvo(key, (c) => ({ ...c, sessionId }))
            refreshRecent()
          } catch (err) {
            console.warn('[discovery] could not save the find-more chat', err)
          }
        },
        fail: (error) => patchTurn(key, id, { status: 'error', progress: null, error }),
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [refreshRecent],
  )

  const convo = convos[activeKey] || emptyConvo(activeKey)
  const { turns, opening, openError } = convo
  // The user's own latest question (a background "find more sites" never blocks the box).
  const latest = turns.filter((t) => !t.auto).at(-1) || null
  // The map shows the newest answer that has sites (a follow-up that only asks
  // "which one?" keeps the last sites on the map). A running "find more" shows its sites so far.
  const withSites = [...turns]
    .reverse()
    .find(
      (t) =>
        (t.result?.kind === 'sites' || t.result?.kind === 'area') &&
        (t.status === 'done' || (t.status === 'running' && t.result.sites?.length)),
    )
  // An answer and its "find more sites" are one list: the map shows the answer, with the new
  // sites after its own (numbered on: 11, 12, …).
  const mapTurn = withSites?.auto ? turns.find((t) => t.id === withSites.parentId) || withSites : withSites
  const more = mapTurn ? turns.find((t) => t.auto && t.parentId === mapTurn.id) : null
  const ownSites = mapTurn?.result?.sites || null
  const moreSites = more?.status === 'done' ? more.result?.sites || null : null
  // The same list object until the sites change: the map redraws its pins and refits only then.
  const sites = useMemo(
    () => (ownSites ? (moreSites?.length ? [...ownSites, ...moreSites] : ownSites) : null),
    [ownSites, moreSites],
  )
  const status = opening ? 'running' : openError ? 'error' : latest ? latest.status : 'idle'

  // Recent: this visit's conversations that are running or not saved yet, then the saved sessions.
  const activeId = convoId(convo)
  const live = Object.values(convos)
    .filter((c) => c.turns.length && (isRunning(c) || !c.sessionId))
    .map((c) => ({ id: convoId(c), label: c.turns[0].query, followUps: Math.max(0, c.turns.length - 1), running: isRunning(c) }))
  const liveSessions = new Set(Object.values(convos).filter((c) => isRunning(c) && c.sessionId).map((c) => c.sessionId))
  const recent = [
    ...live,
    ...saved.filter((s) => !liveSessions.has(s.sessionId)).map((s) => ({ ...s, id: s.sessionId, running: false })),
  ].slice(0, MAX_RECENT + live.length)

  return {
    turns,
    status,
    busy: opening || latest?.status === 'running',
    opening,
    openError,
    title: turns[0]?.query || '',
    sessionId: activeId,
    sites,
    sitesTurnId: mapTurn?.id || '',
    // A "find more" conversation is where the user already looks: the map does not move to it.
    sitesFit: !(withSites?.live && withSites.result?.source === 'find_more'),
    recent,
    run,
    retry,
    open,
    clear,
    startTask,
  }
}

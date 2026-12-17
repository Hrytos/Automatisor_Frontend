import { apiJob } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'
import {
  CHAT_ACTIVITY_EVENT,
  CHAT_TOPIC,
  SOLUTION_STALE_TOPICS,
  createFacilitiesPortfolioSession,
  createFacilityReportSession,
  findOrCreateChatSession,
  getSessionDetails,
  getSessionMessages,
  isFacilitiesPortfolioTopic,
  listAskContextSessions,
  listFacilityReportSessions,
  openFacilitiesPortfolioSession,
  openFacilityReportSession,
} from '../api/abmChat.js'
import { buildIcpSegmentAskPlan, isSegmentWideIcpAsk } from '../lib/icpChatSession.js'

/**
 * Ask Automatisor. Prompts and the model call live in the backend
 * (backend/app/domain/ask_chat.py); this file opens and lists sessions.
 */

export { CHAT_TOPIC }

export const ICP_ASK_INITIAL_QUESTION =
  'Explain why these facilities were recommended for the profile criteria'

export const ICP_ASK_SITE_INITIAL_QUESTION =
  'Explain why this facility was recommended for the profile criteria'

export const ICP_ASK_INCREMENTAL_QUESTION =
  'Explain why these newly matched facilities were recommended for the profile criteria'

export { buildIcpSegmentAskPlan, isSegmentWideIcpAsk }

/**
 * How much research a facility chat answers from (signalMeta.researchLevel). The backend
 * fills the facility prompt's research-level note from this.
 *   micro  the warehouse check only (tags + description), e.g. on Discover
 *          before this team's research is done
 *   mini   (planned) a little more than micro
 *   full   the team's research report (the default)
 */
export const RESEARCH_LEVEL = { MICRO: 'micro', MINI: 'mini', FULL: 'full' }

/**
 * Where this team's research on the site stands, for the micro reply when the
 * warehouse check cannot answer (signalMeta.researchState).
 */
export const MICRO_RESEARCH_STATE = {
  SLOT_FREE: 'slot_free', // not requested, a plan slot is free: Research button
  NO_SLOT: 'no_slot', // not requested, every slot is in use: upgrade
  QUEUED: 'queued', // requested, waiting for a slot: upgrade
  RUNNING: 'running', // requested and running: the countdown
}

// Same text as MICRO_NO_ANSWER_START in backend/app/domain/ask_chat.py.
const MICRO_NO_ANSWER_START =
  'So far I only have basic information about this site, and it does not answer this question. ' +
  'Automatisor only shares information verified from trusted sources, so this needs a deep research.'

const squash = (value) => String(value || '').toLowerCase().replace(/[^a-z]+/g, ' ').trim()

/** True when an assistant reply is a micro "needs a deep research" answer (any state). */
export function isMicroNoAnswer(content) {
  const reply = squash(content)
  return reply.includes('needs a deep research') || reply.includes(squash(MICRO_NO_ANSWER_START).slice(0, 60))
}

export function isIcpTopic(topic) {
  return topic === CHAT_TOPIC.ICP || topic === CHAT_TOPIC.FACILITY_ICP
}

export function isFacilityReportTopic(topic) {
  return topic === CHAT_TOPIC.FACILITY_REPORT
}

export { isFacilitiesPortfolioTopic }

export function isMessagingTopic(topic) {
  return topic === CHAT_TOPIC.MESSAGING_SIGNALS || topic === CHAT_TOPIC.MESSAGING_STRATEGY
}

export function supportsSessionHistory(topic) {
  // History lists every chat type (own, shared, archived), each with a label.
  return Object.values(CHAT_TOPIC).includes(topic) || SOLUTION_STALE_TOPICS.includes(topic)
}

/**
 * Resolve auto-seed for segment-wide ICP Ask (initial or incremental new sites).
 */
export function resolveIcpSegmentAskSeed({ topic, signalMeta, messages, initialQuestion }) {
  const plan = buildIcpSegmentAskPlan({ topic, signalMeta, messages })
  if (plan.kind === 'none') return null

  const siteIds = plan.siteIds || []
  if (!siteIds.length) return null

  if (plan.kind === 'initial') {
    const seed = String(initialQuestion || ICP_ASK_INITIAL_QUESTION).trim()
    return {
      userText: seed,
      icpPass: 'initial',
      icpSiteIds: siteIds,
      seedKeySuffix: 'initial',
    }
  }

  return {
    userText: ICP_ASK_INCREMENTAL_QUESTION,
    icpPass: 'incremental',
    icpSiteIds: siteIds,
    seedKeySuffix: `incremental:${siteIds.sort().join(',')}`,
  }
}

/**
 * Open (find-or-create) a signal session and return sessionId + existing messages.
 */
const inflightAskOpens = new Map()

export async function openAskSession({
  accountId,
  contextScope,
  topic,
  topicRef = '',
  siteRef = '',
  siteId = '',
  icpId = '',
  signal = '',
  persist = true,
}) {
  const identity = {
    topic,
    accountId,
    siteRef: siteId || siteRef,
    icpId: icpId || (topic === CHAT_TOPIC.ICP ? topicRef : ''),
    signal,
  }

  if (!persist) {
    return { sessionId: null, messages: [], session: { sessionId: null, archived: false }, sessions: [], archived: false }
  }

  const key = [
    topic,
    accountId || '',
    identity.siteRef || '',
    identity.icpId || '',
    signal || '',
  ].join('|')
  const existing = inflightAskOpens.get(key)
  if (existing) return existing

  const pending = openAskSessionNow(identity).finally(() => {
    if (inflightAskOpens.get(key) === pending) inflightAskOpens.delete(key)
  })
  inflightAskOpens.set(key, pending)
  return pending
}

async function openAskSessionNow(identity) {
  if (isFacilitiesPortfolioTopic(identity.topic)) {
    const { session, sessions, messages } = await openFacilitiesPortfolioSession()
    return {
      sessionId: session.sessionId,
      messages,
      session,
      sessions,
      archived: !!session.archived,
    }
  }

  if (isFacilityReportTopic(identity.topic)) {
    const { session, sessions, messages } = await openFacilityReportSession(identity)
    return {
      sessionId: session.sessionId,
      messages,
      session,
      sessions,
      archived: !!session.archived,
    }
  }

  const sessionId = await findOrCreateChatSession(identity)
  const messages = await getSessionMessages(sessionId)
  const sessions = supportsSessionHistory(identity.topic) ? await listAskContextSessions(identity) : []
  const session = sessions.find((row) => row.sessionId === sessionId) || {
    sessionId,
    archived: false,
  }
  return { sessionId, messages, session, sessions, archived: !!session.archived }
}

/** List sessions for History UI (active + archived). */
export async function listAskSessions({
  accountId,
  contextScope,
  topic,
  topicRef = '',
  siteRef = '',
  siteId = '',
  icpId = '',
  signal = '',
}) {
  const identity = {
    topic,
    accountId,
    siteRef: siteId || siteRef,
    icpId: icpId || (topic === CHAT_TOPIC.ICP ? topicRef : ''),
    signal,
  }
  if (isFacilityReportTopic(topic)) {
    return listFacilityReportSessions(identity)
  }
  if (isFacilitiesPortfolioTopic(topic)) {
    return listAskContextSessions({ topic: CHAT_TOPIC.FACILITIES })
  }
  return listAskContextSessions(identity)
}

/** List facility report chats for History UI. */
export async function listFacilityAskSessions({ accountId, contextScope, siteRef, siteId }) {
  return listFacilityReportSessions({ accountId, siteRef: siteId || siteRef })
}

/** Start a brand-new portfolio chat (Facilities page New Chat). */
export async function createFacilitiesAskSession({ title } = {}) {
  const session = await createFacilitiesPortfolioSession({ title })
  return { sessionId: session.sessionId, messages: [], session }
}

/** Start a brand-new facility report chat (New Chat). */
export async function createFacilityAskSession({ accountId, contextScope, siteRef, siteId, title }) {
  const session = await createFacilityReportSession({
    accountId,
    siteRef: siteId || siteRef,
    title,
  })
  return { sessionId: session.sessionId, messages: [], session }
}

/** Load messages for a selected history session. */
export async function loadAskSessionMessages(sessionId) {
  const details = await getSessionDetails(sessionId)
  return {
    sessionId: details.sessionId,
    messages: details.messages,
    archived: details.archived,
    session: details,
  }
}

/**
 * Send a user message, get an LLM reply, persist both, and return updated messages.
 */
export async function sendAskMessage({
  sessionId,
  accountId,
  contextScope,
  topic,
  signalMeta,
  userText,
  icpPass = null,
  icpSiteIds = null,
  history = null,
  teamId = '',
  onQueueStatus,
}) {
  // A chat opened from a share carries its own team (a super admin may be in another workspace).
  const tid = teamId || (await getTeamId())
  const result = await apiJob(
    '/ask/send-message',
    {
      teamId: tid,
      sessionId: sessionId || null,
      accountId: accountId || null,
      contextScope: contextScope ?? null,
      topic,
      signalMeta: signalMeta || null,
      userText,
      icpPass,
      icpSiteIds,
      history: Array.isArray(history) ? history : null,
    },
    {
      intervalMs: 1000,
      // Shared chats answer one question at a time; the backend reports whose turn it is.
      onProgress: (progress) => onQueueStatus?.(progress?.queueNote || ''),
    },
  )
  onQueueStatus?.('')
  // The backend saved both turns; let the sidebar's recent chats refresh.
  if (sessionId && typeof window !== 'undefined') window.dispatchEvent(new Event(CHAT_ACTIVITY_EVENT))
  return result
}

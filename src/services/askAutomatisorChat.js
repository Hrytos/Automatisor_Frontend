import { getAskContext } from '../api/askContext.js'
import { getFacilitiesAskContext } from '../api/facilitiesAskContext.js'
import { getIcpAskContext } from '../api/icpAskContext.js'
import { getSolution } from '../api/solution.js'
import {
  CHAT_TOPIC,
  SOLUTION_STALE_TOPICS,
  appendMessages,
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
import systemPromptTemplate from '../prompts/ask-automatisor.md?raw'
import icpPromptTemplate from '../prompts/icp/ask.md?raw'
import facilityPromptTemplate from '../prompts/ask-automatisor-facility.md?raw'
import facilitiesPromptTemplate from '../prompts/ask-automatisor-facilities.md?raw'
import askRulebook from '../prompts/ask-rulebook.md?raw'
import { serializeContextTier, SCOPE_LABEL } from '../utils/contextSerialize.js'
import { createChatCompletion, getAssistantContent } from '../lib/openaiClient.js'
import { DEFAULT_OPENAI_MODEL } from '../lib/openaiModel.js'
import {
  buildIcpSegmentAskPlan,
  isSegmentWideIcpAsk,
  matchSiteIdFromIcpMatch,
} from '../lib/icpChatSession.js'

const MODEL = DEFAULT_OPENAI_MODEL
const MAX_HISTORY = 20

export { CHAT_TOPIC }

export const ICP_ASK_INITIAL_QUESTION =
  'Explain why these facilities were recommended for the profile criteria'

export const ICP_ASK_SITE_INITIAL_QUESTION =
  'Explain why this facility was recommended for the profile criteria'

export const ICP_ASK_INCREMENTAL_QUESTION =
  'Explain why these newly matched facilities were recommended for the profile criteria'

export { buildIcpSegmentAskPlan, isSegmentWideIcpAsk }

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

function isSingleFacilityIcpAsk(signalMeta, icpContext) {
  if (String(signalMeta?.siteIdFilter || '').trim()) return true
  return (icpContext?.facilityCount ?? 0) === 1
}

/**
 * The Ask drawer opens from three different places, and each needs a different
 * job. Without this, every session drifts into a fitment verdict.
 */
function buildSessionTask(signalMeta, topic, icpContext, { icpPass = 'initial' } = {}) {
  const verdict = signalMeta?.fitmentVerdict
  if (verdict) {
    return [
      `Explain why this facility's fitment decision is **${verdict}**.`,
      '',
      'That verdict is the decision of record and the user already sees it on screen. Explain and support it — do not re-decide it.',
      '',
      '- Never state or imply the opposite verdict. If it is **No**, do not open with "Yes" or call the site a promising fit.',
      '- Lead with the verdict, then give the evidence that drives it.',
      '- Genuine counter-evidence is still worth surfacing — frame it as a caveat or something to validate, never as a competing conclusion.',
      '- Never say the verdict was "recorded", "stored", or "given to you". Answer as though it is your own assessment.',
      '',
      '<bad>## Summary\nYes — promising fit.\n\n## Details\n- Large site with labour pressure and many long caveats…</bad>',
      '',
      [
        '<good>## Summary',
        'Not a strong fit for this offering — live-unload / cross-dock flow limits pallet-handling value, though capital spend leaves room for a scoped conversation.',
        '',
        '## Details',
        '- **Ops:** Live-unload / cross-dock posture, not stored-pallet automation',
        '- **Labour:** Real pressure, but bottleneck is dwell/yard flow',
        '- **Watch:** 2025 racking install shows capital appetite for a narrower play</good>',
      ].join('\n'),
    ].join('\n')
  }

  if (isMessagingTopic(topic)) {
    return [
      'Explain the reasoning behind the messaging shown on screen — why these signals were selected for this department, or why this strategy follows from them.',
      '',
      'Ground every claim in the research and the selected signals. Do **not** produce a fitment verdict, and do not write outreach copy.',
    ].join('\n')
  }

  if (topic === CHAT_TOPIC.ICP) {
    const rollup = signalMeta?.segmentFitment || 'Medium'
    const segmentName = String(signalMeta?.segmentName || 'this segment').trim()
    if (isSingleFacilityIcpAsk(signalMeta, icpContext)) {
      return [
        `Explain why **this facility** fits the ideal facility profile **${segmentName}** against the criteria on screen. Fit on screen is **${rollup}**.`,
        '',
        'This is a **single-facility** review. Write about one site only.',
        '',
        '- Do **not** use a "## Facilities" section, facility subheadings, or plural phrasing ("these facilities", "facilities in this segment").',
        '- The verdict on screen is the decision of record — explain and support it; do not re-score.',
        '- Map evidence to the profile criteria (shifts, ground-level pick, sq ft, case volume, MHE, workflow, headcount, etc.).',
        '- Use account-level context only when it supports a claim about **this** site.',
        '- Where a criterion lacks evidence, say so briefly under a **Gaps** bullet in Details — do not invent support.',
        '- Do not answer solution fitment (Yes/No/Maybe) unless the user explicitly asks.',
      ].join('\n')
    }
    if (icpPass === 'incremental') {
      const count = signalMeta?.icpSiteIds?.length || icpContext?.facilityCount || 0
      return [
        `Explain why **${count} newly matched ${count === 1 ? 'facility' : 'facilities'}** in this ideal facility profile were recommended against the criteria.`,
        '',
        'This is an **incremental** update — facilities already explained earlier in this session are in the conversation history. Do **not** repeat them.',
        '',
        '- Add only the new facility block(s) under **## Facilities** (or a brief **## Overview** update first if the segment count changed).',
        '- Each new facility gets its own `### Account — address` heading with **Fit: {High|Medium|Low}**.',
        '- Map evidence to profile criteria; use **Gaps** where evidence is missing.',
        '- Do not re-score verdicts on screen; explain and support them.',
      ].join('\n')
    }
    return [
      `Explain why the facilities in this ideal facility profile were recommended against the profile criteria. Rollup fitment on screen is **${rollup}**.`,
      '',
      'Each facility block includes its own fit (High / Medium / Low). Those per-facility verdicts are the decision of record — explain and support them, do not re-score.',
      '',
      '- Map evidence to the profile criteria dimensions (shifts, ground-level pick, sq ft, case volume, MHE, workflow, headcount, etc.).',
      '- Use account-level context only when it supports a facility-level claim; do not blur site and account facts.',
      '- Where a criterion lacks evidence, say so briefly under a **Gaps** bullet — do not invent support.',
      '- Do not answer solution fitment (Yes/No/Maybe) unless the user explicitly asks.',
    ].join('\n')
  }

  return [
    'Explain the specific signal named above and lay out the evidence behind it: what it is, what the research shows, and why it matters commercially.',
    '',
    'Do **not** turn this into a fitment assessment. Do not answer "is this a good fit", do not give a Yes/No/Maybe verdict, and do not recommend whether to pursue the account — unless the user explicitly asks. Stay on this one signal.',
  ].join('\n')
}

const FIRST_REPLY_SHAPE = [
  'This is the **first** assistant reply in the session. Use exactly these two section labels, in this order:',
  '',
  '```markdown',
  '## Summary',
  '…',
  '## Details',
  '…',
  '```',
  '',
  '**Summary** — 2 sentences max. State the conclusion and the essence of what matters. Do not dump evidence here.',
  '',
  '**Details** — 3–4 bullets max. One idea per bullet. Lead with a short bold label, then one tight clause (numbers welcome).',
  '',
  'Example:',
  '',
  '```markdown',
  '## Summary',
  'Strong fit for this offering — high carton volume and clear labour pressure align with the automation thesis, with a few operational constraints to validate.',
  '',
  '## Details',
  '- **Scale:** ~1.5M sqft and ~40M outbound cartons/year',
  '- **Ops:** 24/7, multi-level storage, some AS/RS already in place',
  '- **Labour:** ~1,050 headcount with overtime and hiring pressure',
  '- **Watch:** dock delays and overnight yard practices need confirmation',
  '```',
  '',
  'Do not add a third section after Details.',
].join('\n')

const ICP_FIRST_REPLY_SHAPE = [
  'This is the **first** assistant reply in the session. Use exactly these section labels, in this order:',
  '',
  '```markdown',
  '## Overview',
  '…',
  '',
  '## Facilities',
  '',
  '### Account Name — Facility address',
  '**Fit: High**',
  '',
  '- **Criterion label** — one tight evidence clause',
  '- **Another criterion** — …',
  '- **Gaps** — only if a major criterion lacks evidence',
  '```',
  '',
  '**Overview** — 2–3 sentences: segment rollup fitment, how many facilities, strongest shared pattern.',
  '',
  '**Facilities** — one `###` heading per facility (account + address). Under each:',
  '- Start with **Fit: {High|Medium|Low}** matching the research block.',
  '- Bullets keyed to the profile criteria (bold label — evidence). Max 6 bullets per facility plus optional **Gaps**.',
  '- Prefer well-verified findings; flag estimates naturally.',
  '',
  'Do not add sections after Facilities. Do not use tables unless the user asks.',
].join('\n')

const ICP_INCREMENTAL_REPLY_SHAPE = [
  'This is an **incremental** update for newly matched facilities. The user already has an earlier Overview + Facilities in this session — do **not** repeat facilities already covered.',
  '',
  'Use these section labels:',
  '',
  '```markdown',
  '## Overview',
  '…optional 1–2 sentences if the facility count changed…',
  '',
  '## Facilities',
  '',
  '### Account Name — Facility address',
  '**Fit: High**',
  '…',
  '```',
  '',
  'Include **Overview** only if useful (e.g. new facility count). Under **Facilities**, add `###` headings **only for the new facilities** in the research block — not ones already in prior replies.',
  '',
  'Do not use tables unless the user asks.',
].join('\n')

const ICP_SINGLE_FACILITY_FIRST_REPLY_SHAPE = [
  'This is the **first** assistant reply in the session. Use exactly these two section labels, in this order:',
  '',
  '```markdown',
  '## Summary',
  '…',
  '',
  '## Details',
  '…',
  '```',
  '',
  '**Summary** — 2 sentences max. State the fit verdict for **this facility** and the main reason it matched (or partially matched) the profile criteria. Do not say "facilities" or lead with jargon — lead with the site and criteria in plain language.',
  '',
  '**Details** — 4–6 bullets max. One idea per bullet. Lead with a short **bold** criterion label, then one tight evidence clause. Include **Gaps** only if a major criterion lacks evidence.',
  '',
  'Example opening for Summary:',
  '',
  '```markdown',
  '## Summary',
  '**Medium** fit for case pick to pallet at this Hatfield DC — distribution scale and dock infrastructure align, but case-pick volume and shift pattern are not verified in research.',
  '',
  '## Details',
  '- **Workflow** — Yankee Candle distribution center; outbound/inbound trailer flow with appointment scheduling',
  '- **Scale** — ~360k sq ft footprint',
  '- **Docks** — 47 loading docks; fenced yard with staging capacity',
  '- **Gaps** — case-pick share, shifts, and MHE type not documented',
  '```',
  '',
  'Do not add a third section. Do not use ## Facilities or ### facility headings.',
].join('\n')

const FOLLOW_UP_SHAPE = [
  'This is a **follow-up** turn. Do **not** use the Summary / Details template.',
  '',
  'Answer dynamically to what the user just asked — prose, short bullets, or a mix — whichever fits the question.',
  'Stay concise and commercially useful. Match length to the question: a yes/no or clarification can be 1–3 sentences; a deeper ask can use a few bullets.',
  'Do not force section headings unless the user explicitly asks for a structured breakdown.',
].join('\n')

function serializeContext(contextData) {
  if (contextData?.preSerialized) {
    return {
      high: contextData.high || '(none)',
      all: contextData.all || '(none)',
    }
  }
  return {
    high: serializeContextTier(contextData?.high) || '(none)',
    all: serializeContextTier(contextData?.all) || '(none)',
  }
}

function buildFacilitiesPortfolioSystemPrompt(facilityResearch, solution) {
  const solutionStr =
    (solution && String(solution).trim()) ||
    'No solution description is on file. Do not claim a site is or is not a fit for a specific offering — answer only what the research supports, and say that the offering has not been defined.'

  return facilitiesPromptTemplate
    .replaceAll('{{FACILITY_RESEARCH}}', facilityResearch || 'No facilities are in this portfolio yet.')
    .replaceAll('{{SOLUTION}}', solutionStr)
}

function buildFacilitySystemPrompt(contextData, signalMeta, solution) {
  const { high, all } = serializeContext(contextData)
  const facilityLabel =
    signalMeta?.facilityAddress ||
    signalMeta?.description ||
    signalMeta?.signal ||
    'This facility'

  const userContext =
    (solution && String(solution).trim()) ||
    '(empty — no solution/role on file. Apply EMPTY USER CONTEXT HANDLING for context-dependent questions.)'

  return facilityPromptTemplate
    .replaceAll('{{CONTEXT_HIGH}}', high)
    .replaceAll('{{CONTEXT_ALL}}', all)
    .replaceAll('{{USER_CONTEXT}}', userContext)
    .replaceAll('{{FACILITY_LABEL}}', facilityLabel)
}

function buildIcpSystemPrompt(icpContext, signalMeta, topic, { icpPass = 'follow_up', isFirstReply = false } = {}) {
  const singleFacility = isSingleFacilityIcpAsk(signalMeta, icpContext)
  let responseShape = FOLLOW_UP_SHAPE
  if (icpPass === 'incremental') {
    responseShape = ICP_INCREMENTAL_REPLY_SHAPE
  } else if (icpPass === 'initial' || isFirstReply) {
    responseShape = singleFacility ? ICP_SINGLE_FACILITY_FIRST_REPLY_SHAPE : ICP_FIRST_REPLY_SHAPE
  }

  const taskPass = icpPass === 'incremental' ? 'incremental' : 'initial'

  return icpPromptTemplate
    .replaceAll('{{SEGMENT_NAME}}', icpContext.segmentName)
    .replaceAll('{{SEGMENT_FITMENT}}', icpContext.segmentFitment)
    .replaceAll('{{ICP_CRITERIA}}', icpContext.criteria)
    .replaceAll('{{FACILITY_EVIDENCE}}', icpContext.facilityEvidence)
    .replaceAll(
      '{{SESSION_TASK}}',
      icpPass === 'follow_up'
        ? 'Answer the user\'s follow-up question using the profile criteria and facility evidence. Stay concise and commercially useful.'
        : buildSessionTask(signalMeta, topic, icpContext, { icpPass: taskPass }),
    )
    .replaceAll('{{RESPONSE_SHAPE}}', responseShape)
}

function buildSignalSystemPrompt(contextData, signalMeta, scope, solution, topic, isFirstReply) {
  const { high, all } = serializeContext(contextData)

  const focusSignal = signalMeta?.signal
    ? `${signalMeta.signal}${signalMeta.description ? ` — ${signalMeta.description}` : ''}`
    : 'General inquiry'
  const scopeLabel = SCOPE_LABEL[scope] ?? scope

  const solutionStr =
    solution ||
    'No solution description is on file. Do not claim the site is or is not a fit for a specific offering — answer only what the research supports, and say that the offering has not been defined.'

  return systemPromptTemplate
    .replaceAll('{{CONTEXT_HIGH}}', high)
    .replaceAll('{{CONTEXT_ALL}}', all)
    .replaceAll('{{FOCUS_SIGNAL}}', focusSignal)
    .replaceAll('{{SCOPE_LABEL}}', scopeLabel)
    .replaceAll('{{SOLUTION}}', solutionStr)
    .replaceAll('{{SESSION_TASK}}', buildSessionTask(signalMeta, topic, null))
    .replaceAll('{{RESPONSE_SHAPE}}', isFirstReply ? FIRST_REPLY_SHAPE : FOLLOW_UP_SHAPE)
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
  history: priorHistory = null,
}) {
  let history
  if (sessionId) {
    const details = await getSessionDetails(sessionId)
    if (details.archived) {
      throw new Error('This conversation is archived and read-only.')
    }
    history = details.messages
  } else {
    history = Array.isArray(priorHistory)
      ? priorHistory.filter((m) => m.role === 'user' || m.role === 'assistant')
      : []
  }
  const isFirstReply = !history.some((m) => m.role === 'assistant')
  const effectiveIcpPass = icpPass || (isFirstReply ? 'initial' : 'follow_up')

  const icpMeta = signalMeta ? { ...signalMeta } : {}
  if (Array.isArray(icpSiteIds) && icpSiteIds.length) {
    icpMeta.icpSiteIds = icpSiteIds
    icpMeta.siteIdsInclude = icpSiteIds
  }

  let systemPrompt
  if (isFacilitiesPortfolioTopic(topic)) {
    const [facilityResearch, solution] = await Promise.all([
      getFacilitiesAskContext(userText),
      getSolution(accountId).catch(() => ''),
    ])
    systemPrompt = buildFacilitiesPortfolioSystemPrompt(facilityResearch, solution)
  } else if (isFacilityReportTopic(topic)) {
    const [contextData, solution] = await Promise.all([
      getAskContext(accountId, contextScope),
      getSolution(accountId).catch(() => ''),
    ])
    systemPrompt = buildFacilitySystemPrompt(contextData, signalMeta, solution)
  } else if (isIcpTopic(topic)) {
    const icpContext = await getIcpAskContext({
      criteria: icpMeta?.icpCriteria,
      segmentName: icpMeta?.segmentName,
      segmentFitment: icpMeta?.segmentFitment,
      matches: icpMeta?.matches,
      accountIdFilter: icpMeta?.accountIdFilter,
      siteIdFilter: icpMeta?.siteIdFilter,
      siteIdsInclude: icpMeta?.siteIdsInclude,
    })
    let passForPrompt = 'follow_up'
    if (effectiveIcpPass === 'incremental') passForPrompt = 'incremental'
    else if (isFirstReply || effectiveIcpPass === 'initial') passForPrompt = 'initial'

    systemPrompt = buildIcpSystemPrompt(icpContext, icpMeta, topic, {
      icpPass: passForPrompt,
      isFirstReply: passForPrompt === 'initial',
    })
  } else {
    const [contextData, solution] = await Promise.all([
      getAskContext(accountId, contextScope),
      getSolution(accountId).catch(() => ''),
    ])
    systemPrompt = buildSignalSystemPrompt(
      contextData,
      signalMeta,
      contextScope,
      solution,
      topic,
      isFirstReply,
    )
  }

  const recentHistory = history.slice(-MAX_HISTORY)

  const apiMessages = [
    { role: 'system', content: `${askRulebook.trim()}\n\n---\n\n${systemPrompt.trim()}` },
    ...recentHistory
      .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content)
      .map((m) => ({ role: m.role, content: m.content })),
    { role: 'user', content: userText },
  ]

  const payload = await createChatCompletion({
    model: MODEL,
    messages: apiMessages,
  })

  const reply = getAssistantContent(payload)
  if (!reply) throw new Error('OpenAI returned an empty response')

  const now = new Date().toISOString()

  let stampedSiteIds = Array.isArray(icpSiteIds) ? icpSiteIds.filter(Boolean) : []
  if (
    isIcpTopic(topic) &&
    isSegmentWideIcpAsk(topic, signalMeta) &&
    !stampedSiteIds.length &&
    (effectiveIcpPass === 'initial' || isFirstReply)
  ) {
    stampedSiteIds = (signalMeta?.matches || [])
      .map((m) => matchSiteIdFromIcpMatch(m))
      .filter(Boolean)
  }

  const icpMessageMeta =
    isIcpTopic(topic) && isSegmentWideIcpAsk(topic, signalMeta) && stampedSiteIds.length
      ? {
          icp_site_ids: stampedSiteIds,
          icp_pass: effectiveIcpPass === 'incremental' ? 'incremental' : 'initial',
        }
      : null

  const newMessages = [
    {
      role: 'user',
      content: userText,
      created_at: now,
      ...(icpMessageMeta ? { metadata: icpMessageMeta } : {}),
    },
    {
      role: 'assistant',
      content: reply,
      created_at: now,
      ...(icpMessageMeta ? { metadata: icpMessageMeta } : {}),
    },
  ]
  if (!sessionId) {
    return { reply, messages: [...history, ...newMessages], title: null }
  }
  const { messages: updatedMessages, title } = await appendMessages(sessionId, newMessages)

  return { reply, messages: updatedMessages, title }
}

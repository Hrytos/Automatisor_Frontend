import {
  executeToolCall,
  listTools,
  previewToolCall,
  toOpenAiResponsesToolDefinition,
} from '../tools/index.js'
import { getCurrentAbmUser } from '../../frontend/src/lib/abmUser.js'
import { getTeamId } from '../../frontend/src/lib/teamId.js'
import { createResponse } from '../../frontend/src/lib/openaiClient.js'
import { DEFAULT_OPENAI_MODEL } from '../../frontend/src/lib/openaiModel.js'
import { PLATFORM_AGENT_SYSTEM_PROMPT } from './prompts/platformAgentSystemPrompt.js'
import { normalizeDomain } from '../tools/common.js'

const ALLOWED_ACTIONS = Object.freeze({
  ADD_ACCOUNT: 'add_accounts',
  ADD_FACILITY: 'add_facilities',
})

const pendingPlans = new Map()

function createPlanId() {
  return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`
}

async function getUserContext() {
  const [user, teamId] = await Promise.all([getCurrentAbmUser(), getTeamId()])
  if (!user?.user_id || !teamId) {
    throw new Error('A signed-in user with an active team is required.')
  }

  return {
    userId: user.user_id,
    email: user.email || null,
    teamId,
  }
}

function parsePlannerResponse(content) {
  try {
    const parsed = JSON.parse(content)
    if (parsed?.status === 'needs_clarification' || parsed?.status === 'unsupported') {
      return parsed
    }
    if (parsed?.message && parsed?.status !== 'needs_clarification' && parsed?.status !== 'unsupported') {
      return { ...parsed, status: 'conversation' }
    }
    if (parsed?.question) return { ...parsed, status: 'needs_clarification' }
    if (typeof parsed?.status === 'string' && parsed.status) {
      return { status: 'needs_clarification', question: parsed.status }
    }
    return { status: 'conversation', message: String(content || '').trim() }
  } catch {
    const message = String(content || '').trim()
    return {
      status: 'conversation',
      message: message || 'I can add accounts or facilities. Tell me which one you want to add.',
    }
  }
}

function plannerOutputText(response) {
  if (String(response?.output_text || '').trim()) return response.output_text
  return (response?.output || [])
    .filter((item) => item.type === 'message')
    .flatMap((item) => item.content || [])
    .map((part) => (part.type === 'output_text' ? part.text : ''))
    .filter(Boolean)
    .join('\n')
    .trim()
}

function normalizePlannerInput(toolName, input = {}) {
  if (toolName === ALLOWED_ACTIONS.ADD_ACCOUNT) {
    const operation = input.operation === 'check' ? 'check' : 'add'
    const accounts = Array.isArray(input.accounts)
      ? input.accounts
          .map((account) => ({
            name: String(account?.name || '').trim(),
            domain: normalizeDomain(account?.domain),
          }))
          .filter((account) => account.name || account.domain)
      : []

    const missingDomain = accounts.find((account) => !account.domain)
    if (operation === 'add' && missingDomain) {
      return {
        status: 'needs_clarification',
        question: `What is the official domain for “${missingDomain.name}”?`,
      }
    }
    if (!accounts.length) {
      return {
        status: 'needs_clarification',
        question: 'Please provide an account name and official domain.',
      }
    }
    return { toolName, input: { operation, accounts } }
  }

  if (toolName === ALLOWED_ACTIONS.ADD_FACILITY) {
    const facilities = Array.isArray(input.facilities)
      ? input.facilities
          .map((facility) => ({
            name: String(facility?.name || '').trim(),
            address: String(facility?.address || '').trim(),
            placeId: facility?.placeId ? String(facility.placeId).trim() : undefined,
          }))
          .filter((facility) => facility.name || facility.address)
      : []
    const accountDomain = normalizeDomain(input.accountDomain)

    if (!accountDomain || !facilities.length) {
      return {
        status: 'needs_clarification',
        question: 'Please provide the account domain and complete facility address.',
      }
    }
    const missingFacility = facilities.find((facility) => !facility.address)
    if (missingFacility) {
      return {
        status: 'needs_clarification',
        question: 'Please provide the complete address for the facility.',
      }
    }
    return {
      toolName,
      input: {
        accountName: input.accountName ? String(input.accountName).trim() : undefined,
        accountDomain,
        validationOverride: input.validationOverride ? String(input.validationOverride).trim() : undefined,
        facilities,
      },
    }
  }

  return {
    status: 'unsupported',
    message: 'I can only add accounts or facilities to the active team portfolio.',
    allowedActions: Object.values(ALLOWED_ACTIONS),
  }
}

async function askPlanner(prompt, context, history = []) {
  const response = await createResponse({
    model: DEFAULT_OPENAI_MODEL,
    instructions: `${PLATFORM_AGENT_SYSTEM_PROMPT}

You have access to the registered function tools supplied with this request.
When all required information is available, you MUST call the appropriate function tool.
The function call is the plan representation; do not write an approval preview, action JSON,
or a description of a tool call as a message. The application creates the preview after the
function call. For facilities, a complete street address is sufficient; placeId is optional.
Never ask for a Google Place ID when the user supplied a complete address.
Before approval, the application validates facility addresses against available place data.
If validation is inconclusive, do not claim the address belongs to the account. Explain the
issue and ask the user to correct it, identify a candidate, or provide a specific reason to
continue. Only include validationOverride when the user explicitly provides that reason.
Do not describe a tool call in plain text.
When required information is missing or the request is unsupported, do not call a tool.
Instead return JSON only, without Markdown or code fences.
For greetings, capability questions, preview-explanation questions, and other ordinary
conversation, answer naturally in plain text. Do not reduce the response to only “What would
you like to add?” Explain the supported account and facility additions, and mention that you can
also check whether an account is already in the active portfolio, before asking what the user wants.
The JSON shape must be:
{
  "status": "needs_clarification" | "unsupported",
  "message": "string",
  "question": "string or null"
}
Always include the status field in clarification or unsupported JSON.

The authenticated context is supplied by the application and is not user-editable:
${JSON.stringify(context)}`,
    input: [
      ...history
        .filter((turn) => (turn.role === 'user' || turn.role === 'assistant') && turn.text)
        .slice(-12)
        .map((turn) => ({
          role: turn.role,
          content: [
            {
              type: turn.role === 'assistant' ? 'output_text' : 'input_text',
              text: String(turn.contextText || turn.text),
            },
          ],
        })),
      { role: 'user', content: [{ type: 'input_text', text: prompt }] },
    ],
    tools: listTools().map(toOpenAiResponsesToolDefinition),
    tool_choice: 'auto',
  })

  const toolCalls = (response.output || [])
    .filter((item) => item.type === 'function_call')
    .map((call) => {
    let input
    try {
      input = JSON.parse(call.arguments || '{}')
    } catch {
      throw new Error('The AI planner returned invalid tool arguments. Please try again.')
    }

    return {
      id: call.call_id || call.id,
      toolName: call.name,
      input,
    }
    })

  if (toolCalls.length) return { status: 'ready', toolCalls }
  return parsePlannerResponse(plannerOutputText(response))
}

export async function planPrompt(prompt, { history = [] } = {}) {
  const context = await getUserContext()
  const modelPlan = await askPlanner(prompt, context, history)
  if (
    modelPlan.status === 'needs_clarification' ||
    modelPlan.status === 'unsupported' ||
    modelPlan.status === 'conversation'
  ) {
    return {
      status: modelPlan.status,
      message: modelPlan.message,
      question: modelPlan.question,
      allowedActions: Object.values(ALLOWED_ACTIONS),
    }
  }

  const normalizedCalls = []
  for (const call of modelPlan.toolCalls || []) {
    const parsed = normalizePlannerInput(call.toolName, call.input)
    if (parsed.status) return parsed
    const preview = await previewToolCall(call.toolName, parsed.input, context)
    normalizedCalls.push({
      id: call.id,
      toolName: parsed.toolName,
      input: parsed.input,
      preview,
    })
  }
  const checks = normalizedCalls.filter(
    (call) => call.toolName === ALLOWED_ACTIONS.ADD_ACCOUNT && call.input.operation === 'check',
  )
  if (checks.length) {
    const checkedAccounts = checks.flatMap((call) =>
      (call.preview?.alreadyPresent || []).map((account) => ({
        name: account.name || account.companyName || account.company_name,
        domain: normalizeDomain(account.domain || account.accountDomain || account.account_domain),
        present: true,
      })).concat(
        (call.preview?.accountsToAdd || []).map((account) => ({
          name: account.name,
          domain: normalizeDomain(account.domain),
          present: false,
        })),
      ),
    )
    return {
      status: 'portfolio_check',
      message: checkedAccounts
        .map((account) => `${account.domain || account.name} ${account.present ? 'is' : 'is not'} in your active team portfolio.`)
        .join(' '),
      checks: checkedAccounts,
    }
  }
  const validationProblems = normalizedCalls.flatMap((call) =>
    (call.preview?.validations || [])
      .filter((validation) => validation.status === 'needs_correction')
      .map((validation) => ({ call, validation })),
  )
  if (validationProblems.length) {
    const first = validationProblems[0].validation
    const candidates = (first.candidates || []).slice(0, 3)
    const candidateText = candidates.length
      ? ` Possible matches: ${candidates.map((candidate) => `${candidate.name || 'Unnamed place'} — ${candidate.address}`).join('; ')}.`
      : ''
    return {
      status: 'needs_clarification',
      message: `I couldn't confidently verify that the account is at this address. ${first.reason}${candidateText} Please correct the address, identify the matching place, or explain why this account operates from it.`,
      validation: first,
    }
  }
  if (!normalizedCalls.length) {
    return {
      status: 'needs_clarification',
      question: 'I could not determine whether to add an account or facility.',
    }
  }

  const hasNewItems = normalizedCalls.some((call) => {
    const preview = call.preview || {}
    return Boolean(preview.accountsToAdd?.length || preview.facilitiesToAdd?.length)
  })
  if (!hasNewItems) {
    const existing = normalizedCalls.flatMap((call) => call.preview?.alreadyPresent || [])
    return {
      status: 'already_present',
      message: 'Those records are already in your active team portfolio.',
      existing,
    }
  }

  const planId = createPlanId()
  pendingPlans.set(planId, {
    prompt: String(prompt || '').trim(),
    toolCalls: normalizedCalls,
    user: context,
  })

  return {
    status: 'awaiting_approval',
    planId,
    prompt: String(prompt || '').trim(),
    message: 'I’ve prepared the addition with the details you provided. Please review it and approve when it looks right.',
    user: context,
    toolCalls: normalizedCalls,
    toolName: normalizedCalls[0].toolName,
    input: normalizedCalls[0].input,
  }
}

export async function runPrompt(prompt, { approved = false, planId = null } = {}) {
  if (!planId) return planPrompt(prompt)

  const savedPlan = pendingPlans.get(planId)
  if (!savedPlan) {
    return {
      status: 'needs_clarification',
      question: 'This approval preview has expired. Please check the request again.',
    }
  }

  if (String(prompt || '').trim() !== savedPlan.prompt) {
    pendingPlans.delete(planId)
    return {
      status: 'needs_clarification',
      question: 'The request changed after the preview. Please check the updated request again.',
    }
  }

  const plan = {
    status: 'awaiting_approval',
    ...savedPlan,
  }
  if (!approved) return plan

  const results = []
  for (const call of plan.toolCalls) {
    results.push({
      toolName: call.toolName,
      result: await executeToolCall(call.toolName, call.input, {
        approved: true,
        userId: plan.user.userId,
        teamId: plan.user.teamId,
      }),
    })
  }
  pendingPlans.delete(planId)

  return {
    status: 'completed',
    toolName: plan.toolCalls.length === 1 ? plan.toolCalls[0].toolName : null,
    toolCalls: plan.toolCalls,
    user: plan.user,
    results,
  }
}

export const orchestrator = Object.freeze({
  planPrompt,
  runPrompt,
  allowedActions: Object.values(ALLOWED_ACTIONS),
  systemPrompt: PLATFORM_AGENT_SYSTEM_PROMPT,
})

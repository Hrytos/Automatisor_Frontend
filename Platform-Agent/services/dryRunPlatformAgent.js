import { createResponse } from '../../frontend/src/lib/openaiClient.js'
import { DEFAULT_OPENAI_MODEL } from '../../frontend/src/lib/openaiModel.js'
import { toOpenAiResponsesToolDefinition, listTools } from '../tools/index.js'
import { PLATFORM_AGENT_SYSTEM_PROMPT } from '../core/prompts/platformAgentSystemPrompt.js'
import { normalizeDomain } from '../tools/common.js'
import { resolveAccountCompanyName } from '../../frontend/src/utils/domain.js'

const DRY_RUN_CONTEXT = Object.freeze({
  userId: 'dry-run-user',
  email: 'dry-run@example.com',
  teamId: 'dry-run-team',
})

function normalizeInput(toolName, input = {}) {
  if (toolName === 'add_accounts') {
    const operation = input.operation === 'check' ? 'check' : 'add'
    const accounts = Array.isArray(input.accounts)
      ? input.accounts
          .map((account) => ({
            name: String(account?.name || '').trim(),
            domain: normalizeDomain(account?.domain),
          }))
          .filter((account) => account.name || account.domain)
      : []
    if (!accounts.length || (operation === 'add' && accounts.some((account) => !account.domain))) {
      return { status: 'needs_clarification', question: 'Please provide each account name and official domain.' }
    }
    return { toolName, input: { operation, accounts } }
  }

  if (toolName === 'add_facilities') {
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
      return { status: 'needs_clarification', question: 'Please provide the account domain and complete facility address.' }
    }
    if (facilities.some((facility) => !facility.address)) {
      return { status: 'needs_clarification', question: 'Please provide the complete address for the facility.' }
    }
    return {
      toolName,
      input: { accountName: input.accountName ? String(input.accountName).trim() : undefined, accountDomain, facilities },
    }
  }

  return { status: 'unsupported', message: 'Only account and facility additions are supported.' }
}

function simulatedPreview(toolName, input) {
  if (toolName === 'add_accounts') {
    return {
      accountsToAdd: input.accounts,
      alreadyPresent: [],
      simulated: true,
    }
  }
  return {
    accountPresent: false,
    account: {
      name: resolveAccountCompanyName({ name: input.accountName, domain: input.accountDomain }),
      domain: input.accountDomain,
      action: 'add_to_portfolio',
    },
    facilitiesToAdd: input.facilities,
    alreadyPresent: [],
    simulated: true,
  }
}

export async function runPlatformAgentDryRun(prompt, context = DRY_RUN_CONTEXT) {
  const response = await createResponse({
    model: DEFAULT_OPENAI_MODEL,
    instructions: `${PLATFORM_AGENT_SYSTEM_PROMPT}

You are running in a dry-run test harness. Do not claim that anything was written.
When the request is actionable, you MUST call the appropriate registered tool. Do not return
an approval preview or action JSON as a message. A complete street address is sufficient for
a facility; placeId is optional.
When it is general, unsupported, or missing required information, return JSON only:
{"status":"needs_clarification"|"unsupported","message":"string","question":"string or null"}

The simulated authenticated context is:
${JSON.stringify(context)}`,
    input: [{ role: 'user', content: [{ type: 'input_text', text: String(prompt || '') }] }],
    tools: listTools().map(toOpenAiResponsesToolDefinition),
    tool_choice: 'auto',
  })

  const rawToolCalls = (response.output || [])
    .filter((item) => item.type === 'function_call')
    .map((call) => ({
      id: call.call_id || call.id,
      toolName: call.name,
      arguments: call.arguments || '{}',
    }))

  const toolCalls = []
  for (const call of rawToolCalls) {
    let input
    try {
      input = JSON.parse(call.arguments)
    } catch {
      return {
        mode: 'dry_run',
        status: 'error',
        prompt,
        error: 'The model returned invalid tool arguments.',
        planner: { model: DEFAULT_OPENAI_MODEL, rawToolCalls },
      }
    }
    const normalized = normalizeInput(call.toolName, input)
    if (normalized.status) {
      return {
        mode: 'dry_run',
        status: normalized.status,
        prompt,
        question: normalized.question,
        planner: { model: DEFAULT_OPENAI_MODEL, rawToolCalls },
      }
    }
    toolCalls.push({
      id: call.id,
      toolName: normalized.toolName,
      input: normalized.input,
      preview: simulatedPreview(normalized.toolName, normalized.input),
    })
  }

  if (!toolCalls.length) {
    let plannerResponse = response.output_text || ''
    try {
      plannerResponse = JSON.parse(plannerResponse)
      if (plannerResponse?.question) {
        plannerResponse.status = 'needs_clarification'
      } else if (plannerResponse?.message) {
        plannerResponse.status = 'conversation'
      } else if (typeof plannerResponse?.status === 'string') {
        plannerResponse = { status: 'needs_clarification', question: plannerResponse.status }
      }
    } catch {
      plannerResponse = { status: 'conversation', message: String(plannerResponse).trim() }
    }
    return {
      mode: 'dry_run',
      status: plannerResponse.status || 'conversation',
      prompt,
      response: plannerResponse,
      planner: { model: DEFAULT_OPENAI_MODEL },
      writes: [],
    }
  }

  return {
    mode: 'dry_run',
    status: 'awaiting_approval',
    prompt,
    user: context,
    planner: { model: DEFAULT_OPENAI_MODEL, toolCalls: rawToolCalls },
    previews: toolCalls,
    writes: toolCalls.map((call) => ({
      toolName: call.toolName,
      wouldExecute: true,
      executed: false,
      reason: 'Dry run: database execution is disabled.',
    })),
  }
}

export function downloadDryRunJson(result, filename = 'platform-agent-dry-run.json') {
  const blob = new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}

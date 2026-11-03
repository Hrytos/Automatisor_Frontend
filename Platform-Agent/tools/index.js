import { addAccountsTool } from './addAccounts.js'
import { addFacilitiesTool } from './addFacilities.js'

export const toolRegistry = Object.freeze({
  [addAccountsTool.name]: addAccountsTool,
  [addFacilitiesTool.name]: addFacilitiesTool,
})

export function getTool(name) {
  return toolRegistry[name] || null
}

export function listTools() {
  return Object.values(toolRegistry)
}

export function toOpenAiToolDefinition(tool) {
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    },
  }
}

export function toOpenAiResponsesToolDefinition(tool) {
  return {
    type: 'function',
    name: tool.name,
    description: tool.description,
    parameters: tool.inputSchema,
  }
}

export async function previewToolCall(name, input, context = {}) {
  const tool = getTool(name)
  if (!tool) {
    const error = new Error(`Unknown tool: ${name}`)
    error.code = 'UNKNOWN_TOOL'
    throw error
  }
  if (!tool.preview) return null
  return tool.preview(input, context)
}

export async function executeToolCall(name, input, context = {}) {
  const tool = getTool(name)
  if (!tool) {
    const error = new Error(`Unknown tool: ${name}`)
    error.code = 'UNKNOWN_TOOL'
    throw error
  }

  if (tool.approval === 'required' && context.approved !== true) {
    const error = new Error(`Approval is required before executing ${name}.`)
    error.code = 'APPROVAL_REQUIRED'
    throw error
  }

  if (!context.userId || !context.teamId) {
    const error = new Error(`User and team context are required before executing ${name}.`)
    error.code = 'USER_CONTEXT_REQUIRED'
    throw error
  }

  return tool.execute(input, context)
}

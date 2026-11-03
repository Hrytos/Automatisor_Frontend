import { apiJob } from './apiClient.js'

/**
 * Raw OpenAI requests, kept only for Platform-Agent test tooling. They run through the
 * backend (super admins only); app features call their own backend routes instead.
 */
export async function createChatCompletion(body) {
  return apiJob('/ai/chat-completion', { body }, { intervalMs: 1000 })
}

/** Forward a /v1/responses body (web_search). */
export async function createResponse(body) {
  return apiJob('/ai/response', { body }, { intervalMs: 1000 })
}

export function getAssistantContent(payload) {
  return payload?.choices?.[0]?.message?.content ?? ''
}

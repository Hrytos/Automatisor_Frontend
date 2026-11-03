import { supabase } from './supabaseClient.js'
import { markOpenAiCreditsExhausted, markOpenAiRateLimited } from './openAiRateLimit.js'

/**
 * The only way the app reaches the FastAPI backend.
 *
 * Requests go to `${VITE_API_URL}/api/v1/...`. VITE_API_URL is empty in normal setups:
 * Vite proxies /api in dev and Amplify rewrites /api in production.
 * Each call sends the Supabase access token and retries once after a refresh on 401.
 */
const API_BASE = `${String(import.meta.env.VITE_API_URL || '').replace(/\/$/, '')}/api/v1`

export class ApiError extends Error {
  constructor(message, { status = 0, code = '', body = null } = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.body = body
  }
}

async function accessToken() {
  if (!supabase) return ''
  const { data } = await supabase.auth.getSession()
  return data?.session?.access_token || ''
}

function buildUrl(path, query) {
  const url = `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`
  if (!query) return url
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value == null || value === '') continue
    if (Array.isArray(value)) {
      for (const v of value) if (v != null && v !== '') params.append(key, String(v))
    } else {
      params.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value))
    }
  }
  const qs = params.toString()
  return qs ? `${url}?${qs}` : url
}

async function readError(res) {
  let body = null
  try {
    body = await res.json()
  } catch {
    // not JSON
  }
  const message =
    (typeof body?.error === 'string' && body.error) ||
    body?.error?.message ||
    (typeof body?.detail === 'string' && body.detail) ||
    `Request failed (${res.status})`
  noteAiStatus(res.status)
  return new ApiError(message, { status: res.status, code: body?.code || '', body })
}

/** OpenAI runs in the backend; mirror its quota / rate-limit state for the banners. */
function noteAiStatus(status) {
  if (status === 402) markOpenAiCreditsExhausted()
  else if (status === 429) markOpenAiRateLimited()
}

/**
 * @param {string} method
 * @param {string} path  path under /api/v1, e.g. `/accounts`
 * @param {{ body?: unknown, query?: Record<string, unknown>, signal?: AbortSignal, auth?: boolean }} [opts]
 */
export async function apiRequest(method, path, { body, query, signal, auth = true } = {}) {
  const send = async () => {
    const headers = {}
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    if (auth) {
      const token = await accessToken()
      if (token) headers.Authorization = `Bearer ${token}`
    }
    return fetch(buildUrl(path, query), {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    })
  }

  let res = await send()
  if (res.status === 401 && auth && supabase) {
    const { error } = await supabase.auth.refreshSession()
    if (!error) res = await send()
  }
  if (!res.ok) throw await readError(res)
  if (res.status === 204) return null
  const text = await res.text()
  return text ? JSON.parse(text) : null
}

export const apiGet = (path, query, opts) => apiRequest('GET', path, { ...opts, query })
/**
 * Read-only routes (list-*, get-*, fetch-*, load-*, *-bundle, project-context). When several parts
 * of a page ask for the same one with the same body at the same moment, they share one request.
 * Each caller gets its own copy of the result, so one caller's edits never leak into another's.
 */
const SHAREABLE_READ = /\/(list|get|fetch|load)-[^/]*$|-bundle$|\/project-context$/
const inflightReads = new Map()

export function apiPost(path, body, opts) {
  const payload = body ?? {}
  if (opts?.signal || !SHAREABLE_READ.test(path)) {
    return apiRequest('POST', path, { ...opts, body: payload })
  }
  const key = `${path}\n${JSON.stringify(payload)}`
  let pending = inflightReads.get(key)
  if (!pending) {
    pending = apiRequest('POST', path, { ...opts, body: payload }).finally(() => {
      if (inflightReads.get(key) === pending) inflightReads.delete(key)
    })
    inflightReads.set(key, pending)
  }
  return pending.then((data) => (data && typeof data === 'object' ? structuredClone(data) : data))
}
export const apiPut = (path, body, opts) => apiRequest('PUT', path, { ...opts, body: body ?? {} })
export const apiPatch = (path, body, opts) => apiRequest('PATCH', path, { ...opts, body: body ?? {} })
export const apiDelete = (path, body, opts) =>
  apiRequest('DELETE', path, { ...opts, ...(body === undefined ? {} : { body }) })

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Run a backend endpoint as a background job and wait for its result.
 * The request returns a job id at once; this polls /jobs/{id} until it finishes,
 * so long AI runs never sit on one HTTP request.
 *
 * @param {string} path
 * @param {object} body
 * @param {{ intervalMs?: number, onProgress?: (progress: object) => void, signal?: AbortSignal }} [opts]
 */
export async function apiJob(path, body, { intervalMs = 1000, onProgress, signal } = {}) {
  const { jobId } = await apiPost(path, { ...(body || {}), __job: true }, { signal })
  let lastProgress = null
  for (;;) {
    if (signal?.aborted) throw new ApiError('Cancelled', { status: 0, code: 'aborted' })
    const job = await apiGet(`/jobs/${jobId}`, undefined, { signal })
    if (job?.progress && onProgress && JSON.stringify(job.progress) !== lastProgress) {
      lastProgress = JSON.stringify(job.progress)
      onProgress(job.progress)
    }
    if (job?.status === 'succeeded') return job.result
    if (job?.status === 'failed') {
      noteAiStatus(job.error?.status)
      throw new ApiError(job.error?.message || 'Job failed', { status: job.error?.status || 500 })
    }
    // The server no longer knows this job (restart or another instance): say so rather than
    // returning an empty result that callers would read as data.
    if (job?.status === 'unknown') {
      throw new ApiError('This request was interrupted on the server. Try again.', { status: 503, code: 'job_lost' })
    }
    await sleep(intervalMs)
  }
}

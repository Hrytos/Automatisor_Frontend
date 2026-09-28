import { supabase } from './supabaseClient.js'

async function readFunctionError(error) {
  if (!error) return ''
  try {
    const body = await error.context?.json?.()
    if (body?.error) return body.error
  } catch {
    // Body may already have been consumed.
  }
  return error.message || ''
}

function isUnauthorized(detail, error) {
  if (detail === 'Not signed in.') return true
  if (error?.context?.status === 401) return true
  return /401|unauthorized|not signed in/i.test(String(error?.message || ''))
}

/**
 * Invoke a Supabase edge function with the current user's JWT (explicit Bearer header).
 * Retries once after refreshSession when the gateway or function returns 401.
 */
export async function invokeAuthedFunction(functionName, body = {}, { optional = false } = {}) {
  if (!supabase) {
    if (optional) return null
    throw new Error('Supabase is not configured.')
  }

  const invokeOnce = async () => {
    const {
      data: { session },
      error: sessionError,
    } = await supabase.auth.getSession()
    if (sessionError) throw sessionError
    if (!session?.access_token) {
      return { data: null, error: null, noSession: true }
    }
    const result = await supabase.functions.invoke(functionName, {
      body,
      headers: { Authorization: `Bearer ${session.access_token}` },
    })
    return { ...result, noSession: false }
  }

  let { data, error, noSession } = await invokeOnce()
  if (noSession) {
    if (optional) return null
    throw new Error('Not signed in.')
  }

  let detail = data?.error || (await readFunctionError(error))
  if (isUnauthorized(detail, error)) {
    const { error: refreshErr } = await supabase.auth.refreshSession()
    if (!refreshErr) {
      ;({ data, error, noSession } = await invokeOnce())
      if (noSession) {
        if (optional) return null
        throw new Error('Not signed in.')
      }
      detail = data?.error || (await readFunctionError(error))
    }
  }

  if (error || data?.error) {
    throw new Error(detail || error?.message || `Failed to call ${functionName}.`)
  }
  return data
}

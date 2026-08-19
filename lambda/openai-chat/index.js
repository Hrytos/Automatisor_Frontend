const { createClient } = require('@supabase/supabase-js')

function resolveAllowOrigin(requestOrigin) {
  const configured = String(process.env.ALLOWED_ORIGIN || '*').trim()
  if (configured === '*') return '*'
  const allowed = configured.split(',').map((value) => value.trim()).filter(Boolean)
  if (!requestOrigin) return allowed[0] || '*'
  return allowed.includes(requestOrigin) ? requestOrigin : allowed[0] || '*'
}

function jsonHeaders(requestOrigin) {
  return {
    'Access-Control-Allow-Origin': resolveAllowOrigin(requestOrigin),
    'Access-Control-Allow-Headers': 'authorization,content-type',
    'Content-Type': 'application/json',
  }
}

exports.handler = async (event) => {
  const origin = event.headers?.origin || event.headers?.Origin || ''

  try {
    const authHeader = event.headers?.authorization || event.headers?.Authorization
    if (!authHeader) {
      return {
        statusCode: 401,
        headers: jsonHeaders(origin),
        body: JSON.stringify({ error: { message: 'Missing Authorization header' } }),
      }
    }

    const supabaseUrl = process.env.SUPABASE_URL
    const supabaseAnonKey = process.env.SUPABASE_ANON_KEY
    const openaiKey = process.env.OPENAI_API_KEY

    if (!supabaseUrl || !supabaseAnonKey) {
      return {
        statusCode: 500,
        headers: jsonHeaders(origin),
        body: JSON.stringify({ error: { message: 'Supabase env is not configured on Lambda' } }),
      }
    }

    if (!openaiKey) {
      return {
        statusCode: 500,
        headers: jsonHeaders(origin),
        body: JSON.stringify({ error: { message: 'OPENAI_API_KEY is not configured on Lambda' } }),
      }
    }

    const supabase = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
    })

    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser()

    if (userError || !user) {
      return {
        statusCode: 401,
        headers: jsonHeaders(origin),
        body: JSON.stringify({ error: { message: 'Unauthorized' } }),
      }
    }

    const body = JSON.parse(event.body || '{}')

    const openaiRes = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${openaiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })

    const text = await openaiRes.text()
    return {
      statusCode: openaiRes.status,
      headers: jsonHeaders(origin),
      body: text,
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected proxy error'
    return {
      statusCode: 500,
      headers: jsonHeaders(origin),
      body: JSON.stringify({ error: { message } }),
    }
  }
}

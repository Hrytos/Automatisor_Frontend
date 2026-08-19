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

function parseBody(event) {
  const raw = event.body || '{}'
  if (event.isBase64Encoded) {
    return JSON.parse(Buffer.from(raw, 'base64').toString('utf8'))
  }
  return JSON.parse(raw)
}

async function verifySupabaseUser(authHeader, supabaseUrl, supabaseAnonKey) {
  const res = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: {
      Authorization: authHeader,
      apikey: supabaseAnonKey,
    },
  })
  if (!res.ok) return null
  const user = await res.json()
  return user?.id ? user : null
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

    const user = await verifySupabaseUser(authHeader, supabaseUrl, supabaseAnonKey)
    if (!user) {
      return {
        statusCode: 401,
        headers: jsonHeaders(origin),
        body: JSON.stringify({ error: { message: 'Unauthorized' } }),
      }
    }

    const body = parseBody(event)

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
    console.error('[openai-chat]', message)
    return {
      statusCode: 500,
      headers: jsonHeaders(origin),
      body: JSON.stringify({ error: { message } }),
    }
  }
}

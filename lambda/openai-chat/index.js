/**
 * Thin OpenAI proxy. CORS is configured on the Function URL and HttpApi in template.yaml —
 * do not add Access-Control-* headers here or browsers see duplicates.
 */

function jsonHeaders() {
  return { 'Content-Type': 'application/json' }
}

function parseBody(event) {
  const raw = event.body || '{}'
  if (event.isBase64Encoded) {
    return JSON.parse(Buffer.from(raw, 'base64').toString('utf8'))
  }
  return JSON.parse(raw)
}

function requestPath(event) {
  return event.rawPath || event.requestContext?.http?.path || ''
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

async function forwardOpenAi(openaiKey, openAiPath, body) {
  const openaiRes = await fetch(`https://api.openai.com/v1/${openAiPath}`, {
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
    headers: jsonHeaders(),
    body: text,
  }
}

exports.handler = async (event) => {
  try {
    const authHeader = event.headers?.authorization || event.headers?.Authorization
    if (!authHeader) {
      return {
        statusCode: 401,
        headers: jsonHeaders(),
        body: JSON.stringify({ error: { message: 'Missing Authorization header' } }),
      }
    }

    const supabaseUrl = process.env.SUPABASE_URL
    const supabaseAnonKey = process.env.SUPABASE_ANON_KEY
    const openaiKey = process.env.OPENAI_API_KEY

    if (!supabaseUrl || !supabaseAnonKey) {
      return {
        statusCode: 500,
        headers: jsonHeaders(),
        body: JSON.stringify({ error: { message: 'Supabase env is not configured on Lambda' } }),
      }
    }

    if (!openaiKey) {
      return {
        statusCode: 500,
        headers: jsonHeaders(),
        body: JSON.stringify({ error: { message: 'OPENAI_API_KEY is not configured on Lambda' } }),
      }
    }

    const user = await verifySupabaseUser(authHeader, supabaseUrl, supabaseAnonKey)
    if (!user) {
      return {
        statusCode: 401,
        headers: jsonHeaders(),
        body: JSON.stringify({ error: { message: 'Unauthorized' } }),
      }
    }

    const path = requestPath(event)
    const body = parseBody(event)

    if (path.endsWith('/openai/responses')) {
      return forwardOpenAi(openaiKey, 'responses', body)
    }

    return forwardOpenAi(openaiKey, 'chat/completions', body)
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected proxy error'
    console.error('[openai-chat]', message)
    return {
      statusCode: 500,
      headers: jsonHeaders(),
      body: JSON.stringify({ error: { message } }),
    }
  }
}

// @ts-nocheck
import { createClient } from 'npm:@supabase/supabase-js@2'
import { approveSignupRequestCore } from '../_shared/approveSignupCore.ts'
import { parseSlackApproverIds } from '../_shared/superAdmin.ts'
import {
  SIGNUP_APPROVE_ACTION_ID,
  loadSignupCardContext,
  signupBlocks,
  updateSignupSlackApproving,
  updateSignupSlackFailed,
} from '../_shared/slackSignup.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers':
    'authorization, x-client-info, apikey, content-type, x-slack-signature, x-slack-request-timestamp',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const signingSecret = Deno.env.get('SLACK_SIGNING_SECRET')?.trim()
    if (!signingSecret) {
      throw new Error('SLACK_SIGNING_SECRET is not configured.')
    }

    const rawBody = await req.text()
    if (!(await verifySlackSignature(signingSecret, req.headers, rawBody))) {
      return new Response('Invalid signature', { status: 401 })
    }

    const params = new URLSearchParams(rawBody)
    const payloadRaw = params.get('payload')
    if (!payloadRaw) {
      return new Response('Missing payload', { status: 400 })
    }
    const payload = JSON.parse(payloadRaw)

    if (payload.type === 'url_verification') {
      return new Response(JSON.stringify({ challenge: payload.challenge }), {
        headers: { 'Content-Type': 'application/json' },
      })
    }

    if (payload.type !== 'block_actions') {
      return slackAck('')
    }

    const action = (payload.actions || []).find((a) => a.action_id === SIGNUP_APPROVE_ACTION_ID)
    if (!action) {
      return slackAck('')
    }

    const slackUserId = payload.user?.id || ''
    const slackUserName = payload.user?.username || payload.user?.name || slackUserId
    const approverAllowlist = parseSlackApproverIds(Deno.env.get('SLACK_APPROVER_USER_IDS'))

    if (approverAllowlist && !approverAllowlist.has(slackUserId)) {
      return slackAck('You are not allowed to approve signups.', true)
    }

    const userId = String(action.value || '').trim()
    if (!userId) {
      return slackAck('Missing user id on this action.', true)
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    if (!supabaseUrl || !serviceKey) {
      throw new Error('Supabase environment is not configured.')
    }
    const admin = createClient(supabaseUrl, serviceKey)

    const messageChannel = payload.channel?.id || payload.message?.channel || payload.container?.channel_id
    const messageTs = payload.message?.ts || payload.container?.message_ts
    const channelTs =
      messageChannel && messageTs ? { channel: String(messageChannel), ts: String(messageTs) } : undefined

    const { user, org } = await loadSignupCardContext(admin, userId)
    if (!user) {
      return slackAck('User not found.', true)
    }

    if (user.access_enabled) {
      return slackReplaceBlocks(signupBlocks({ user, org, status: 'approved' }))
    }

    const approvingBlocks = signupBlocks({ user, org, status: 'approving' })

    const appUrl = Deno.env.get('APP_URL') || 'https://app.automatisor.com'
    const redirectTo = appUrl
    const approvedByLabel = `@${slackUserName}`

    const background = async () => {
      try {
        if (channelTs) {
          await updateSignupSlackApproving(admin, userId, channelTs)
        }
        const result = await approveSignupRequestCore(admin, userId, {
          redirectTo,
          approvedVia: 'slack',
          approvedByLabel,
        })
        if (result.emailWarning) {
          console.warn('[slack-signup-interactivity] email:', result.emailWarning)
        }
      } catch (err) {
        console.error('[slack-signup-interactivity] background approve:', err)
        try {
          await updateSignupSlackFailed(admin, userId)
        } catch (slackErr) {
          console.error('[slack-signup-interactivity] failed to update Slack card:', slackErr)
        }
      }
    }

    if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime.waitUntil) {
      EdgeRuntime.waitUntil(background())
    } else {
      background().catch((err) => console.error('[slack-signup-interactivity]', err))
    }

    return slackReplaceBlocks(approvingBlocks)
  } catch (err) {
    console.error('[slack-signup-interactivity]', err)
    return slackAck(err instanceof Error ? err.message : 'Approval failed.', true)
  }
})

function slackReplaceBlocks(blocks, ephemeralText?: string) {
  const body: Record<string, unknown> = {
    replace_original: true,
    blocks,
  }
  if (ephemeralText) {
    body.response_type = 'ephemeral'
    body.text = ephemeralText
  }
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
  })
}

function slackAck(text, ephemeral = false) {
  const body = text
    ? ephemeral
      ? { response_type: 'ephemeral', text }
      : { text }
    : {}
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
  })
}

async function verifySlackSignature(secret, headers, rawBody) {
  const timestamp = headers.get('x-slack-request-timestamp') || ''
  const signature = headers.get('x-slack-signature') || ''
  if (!timestamp || !signature) return false

  const ageSec = Math.abs(Date.now() / 1000 - Number(timestamp))
  if (!Number.isFinite(ageSec) || ageSec > 60 * 5) return false

  const base = `v0:${timestamp}:${rawBody}`
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(base))
  const digest = 'v0=' + [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('')
  return timingSafeEqual(digest, signature)
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false
  let out = 0
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return out === 0
}


// @ts-nocheck
import { createClient } from 'npm:@supabase/supabase-js@2'
import { sendSesMail } from '../_shared/smtp.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    if (!supabaseUrl || !serviceKey) {
      throw new Error('Supabase environment is not configured on this function.')
    }

    const body = await req.json().catch(() => ({}))
    const email = String(body.email || '').trim().toLowerCase()
    if (!email) return json({ ok: true })

    const admin = createClient(supabaseUrl, serviceKey)
    const { data: user } = await admin
      .from('automatisor_user')
      .select('email, first_name, full_name, access_enabled')
      .ilike('email', email)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle()

    if (!user || user.access_enabled) return json({ ok: true })

    const name = user.first_name || user.full_name || 'there'
    await sendSesMail({
      to: user.email,
      subject: 'We received your Automatisor request',
      text: [
        `Hi ${name},`,
        '',
        'We received your request to sign up for Automatisor.',
        'We will email you again once your account is approved so you can set your password and sign in.',
        '',
        '— Automatisor',
      ].join('\n'),
      html: `<p>Hi ${escapeHtml(name)},</p>
<p>We received your request to sign up for Automatisor.</p>
<p>We will email you again once your account is approved so you can set your password and sign in.</p>
<p>— Automatisor</p>`,
    })

    return json({ ok: true })
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Failed to send email.' }, 500)
  }
})

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

function escapeHtml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

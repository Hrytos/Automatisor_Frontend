// @ts-nocheck
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

export function isResearchSlackConfigured() {
  return Boolean(
    Deno.env.get('SLACK_BOT_TOKEN')?.trim() && Deno.env.get('SLACK_RESEARCH_CHANNEL_ID')?.trim(),
  )
}

function escapeMrkdwn(value) {
  return String(value || '—')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

async function slackApi(method, body) {
  const token = Deno.env.get('SLACK_BOT_TOKEN')?.trim()
  if (!token) throw new Error('SLACK_BOT_TOKEN is not configured.')
  const res = await fetch(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify(body),
  })
  const data = await res.json()
  if (!data.ok) throw new Error(data.error || `Slack ${method} failed`)
  return data
}

function field(label, value) {
  return { type: 'mrkdwn', text: `*${label}:*\n${escapeMrkdwn(value)}` }
}

function researchBlocks({ title, account, site, teamName, requester }) {
  const fields = [
    field('Account', account.name),
    field('Domain', account.domain),
    field('Account ID', account.id),
  ]
  if (site) {
    fields.push(field('Site', site.address))
    fields.push(field('Site ID', site.id))
  }
  fields.push(field('Team', teamName))
  fields.push(field('Requested by', requester))

  return [
    { type: 'header', text: { type: 'plain_text', text: title, emoji: true } },
    { type: 'section', fields },
  ]
}

async function loadContext(admin: SupabaseClient, teamId: string, accountId: string, siteId: string | null) {
  const [{ data: account }, { data: team }, siteResult, accountLink, siteLink] = await Promise.all([
    admin.from('accounts').select('account_id, company_name, account_domain').eq('account_id', accountId).maybeSingle(),
    admin.from('automatisor_team').select('name').eq('team_id', teamId).maybeSingle(),
    siteId
      ? admin.from('account_sites').select('site_id, full_address').eq('site_id', siteId).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    admin
      .from('automatisor_team_account')
      .select('account_id, slack_research_message_ts')
      .eq('team_id', teamId)
      .eq('account_id', accountId)
      .maybeSingle(),
    siteId
      ? admin
          .from('automatisor_team_site')
          .select('site_id, slack_research_message_ts')
          .eq('team_id', teamId)
          .eq('site_id', siteId)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ])

  const columnMissing = [accountLink.error, siteLink.error, siteResult.error].some((error) =>
    /slack_research_message_ts/i.test(error?.message || ''),
  )
  if (columnMissing) return { migrationRequired: true }

  if (accountLink.error) throw new Error(accountLink.error.message)
  if (siteLink.error) throw new Error(siteLink.error.message)
  if (siteResult.error) throw new Error(siteResult.error.message)

  return {
    account,
    teamName: team?.name || teamId,
    site: siteResult.data,
    accountLink: accountLink.data,
    siteLink: siteLink.data,
  }
}

/**
 * Post one Slack message for an account request, a site request, or both when they arrive together.
 * Slack failing does not stop the Asana task, and the other way around.
 */
export async function postResearchSlack(
  admin: SupabaseClient,
  {
    teamId,
    accountId,
    siteId = null,
    requester = '—',
    asanaUrl = null,
  }: {
    teamId: string
    accountId: string
    siteId?: string | null
    requester?: string
    asanaUrl?: string | null
  },
) {
  if (!isResearchSlackConfigured()) return { skipped: true, reason: 'slack_not_configured' }

  const context = await loadContext(admin, teamId, accountId, siteId)
  if (context.migrationRequired) return { skipped: true, reason: 'migration_required' }
  if (!context.accountLink || !context.account) return { skipped: true, reason: 'account_not_linked' }
  if (siteId && !context.siteLink) return { skipped: true, reason: 'site_not_linked' }

  const accountAnnounced = Boolean(context.accountLink.slack_research_message_ts)
  const siteAnnounced = Boolean(context.siteLink?.slack_research_message_ts)
  if (siteId ? siteAnnounced : accountAnnounced) return { skipped: true, reason: 'already_posted' }

  const includeAccount = !accountAnnounced
  const title = siteId
    ? includeAccount
      ? 'New account and site request'
      : 'New site request'
    : 'New account request'

  const account = {
    id: accountId,
    name: context.account.company_name || '—',
    domain: context.account.account_domain || '—',
  }
  const site = siteId
    ? { id: siteId, address: context.site?.full_address || '—' }
    : null

  const channel = Deno.env.get('SLACK_RESEARCH_CHANNEL_ID').trim()
  const text = site
    ? `${title}: ${account.name} — ${site.address}`
    : `${title}: ${account.name}`

  const blocks = researchBlocks({
    title,
    account,
    site,
    teamName: context.teamName,
    requester,
  })
  if (asanaUrl) {
    blocks.push({
      type: 'context',
      elements: [{ type: 'mrkdwn', text: `<${asanaUrl}|Open in Asana>` }],
    })
  }

  try {
    const post = await slackApi('chat.postMessage', {
      channel,
      text,
      blocks,
    })

    const stamp = {
      slack_research_channel_id: post.channel,
      slack_research_message_ts: post.ts,
    }

    if (includeAccount) {
      const { error } = await admin
        .from('automatisor_team_account')
        .update(stamp)
        .eq('team_id', teamId)
        .eq('account_id', accountId)
      if (error) console.warn('[research-slack] Failed to save account message ts:', error.message)
    }
    if (siteId) {
      const { error } = await admin
        .from('automatisor_team_site')
        .update(stamp)
        .eq('team_id', teamId)
        .eq('site_id', siteId)
      if (error) console.warn('[research-slack] Failed to save site message ts:', error.message)
    }

    return { ok: true, channel: post.channel, ts: post.ts }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'slack_failed'
    console.warn('[research-slack]', message)
    return { skipped: true, reason: message }
  }
}

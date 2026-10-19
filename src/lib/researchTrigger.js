import { supabase } from './supabaseClient.js'

/**
 * Ask the research-trigger Lambda (lambda/research-trigger) to start a sources run.
 * Does nothing until VITE_RESEARCH_TRIGGER_URL is set.
 * Failures are logged and never block the add or the Request click.
 */
export async function triggerResearchRun({ teamId, accountId, siteId = null }) {
  const url = String(import.meta.env.VITE_RESEARCH_TRIGGER_URL || '').trim()
  if (!url || !supabase || !teamId || !accountId) return null
  try {
    const {
      data: { session },
    } = await supabase.auth.getSession()
    if (!session?.access_token) return null
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ teamId, accountId, siteId }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) console.warn('[research-trigger] Run not started', data?.error || res.status)
    return data
  } catch (err) {
    console.warn('[research-trigger] Run not started', err)
    return null
  }
}

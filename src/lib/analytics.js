import { useEffect, useRef } from 'react'
import posthog from 'posthog-js'

let didInit = false

export function initAnalytics() {
  const token = String(import.meta.env.VITE_POSTHOG_PROJECT_TOKEN || '').trim()
  const host = String(import.meta.env.VITE_POSTHOG_HOST || 'https://us.i.posthog.com').trim()
  if (!token) {
    console.warn('[analytics] VITE_POSTHOG_PROJECT_TOKEN is missing; PostHog is disabled')
    return
  }
  if (didInit) return
  didInit = true

  posthog.init(token, {
    api_host: host,
    defaults: '2026-05-30',
    // Hash stripping only turns on by itself at defaults 2026-06-25.
    // Supabase confirmation links put access_token in the hash of /.
    disable_capture_url_hashes: true,
    capture_pageview: 'history_change',
    capture_pageleave: true,
    // Named events and pageviews are the activity log. Raw clicks label the wrong element.
    autocapture: false,
    person_profiles: 'identified_only',
    session_recording: {
      maskAllInputs: true,
    },
  })
}

export function identifyUser(user, extras = {}) {
  if (!user?.user_id) return

  const orgId = extras.workspace_org_id || user.org_id
  posthog.identify(user.user_id, {
    email: user.email,
    name: user.full_name || undefined,
    org_id: user.org_id,
    team_id: extras.team_id,
    user_verified: user.user_verified,
    access_enabled: user.access_enabled,
    onboarding_complete: extras.team_onboarding_complete,
    is_super_admin: extras.is_super_admin,
    workspace_org_id: orgId,
    impersonating: extras.impersonating,
  })
  if (orgId) posthog.group('organization', orgId)
  if (extras.team_id) posthog.group('team', extras.team_id)
}

export function capture(event, properties) {
  posthog.capture(event, properties)
}

export function resetAnalytics() {
  posthog.reset()
}

function panelLabel(title, analyticsName) {
  if (analyticsName) return analyticsName
  if (typeof title === 'string' && title.trim()) return title.trim()
  if (typeof title === 'number') return String(title)
  return 'panel'
}

/** Fire panel opened/closed when `open` flips. Ignores title nodes that are not strings. */
export function useCaptureOpen(open, { name, title, extra } = {}) {
  const prevOpen = useRef(false)
  const extraRef = useRef(extra)
  extraRef.current = extra
  const panel = panelLabel(title, name)

  useEffect(() => {
    const isOpen = Boolean(open)
    if (isOpen === prevOpen.current) return
    prevOpen.current = isOpen
    capture(isOpen ? 'panel opened' : 'panel closed', {
      panel,
      ...(extraRef.current || {}),
    })
  }, [open, panel])
}

export { posthog }

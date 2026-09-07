import { useEffect, useRef } from 'react'
import posthog from 'posthog-js'

let didInit = false
let identifiedId = null
let currentScreen = null
let screenEnteredAt = null

function screenUrl(screen) {
  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  return `${origin}/${screen}`
}

function durationSecondsSince(startedAt) {
  if (!startedAt) return 0
  return Math.max(0, Math.round((Date.now() - startedAt) / 1000))
}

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
    capture_pageview: false,
    capture_pageleave: true,
    autocapture: true,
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
    is_super_admin: extras.is_super_admin,
    workspace_org_id: orgId,
    impersonating: extras.impersonating,
  })
  identifiedId = user.user_id

  if (orgId) posthog.group('organization', orgId)
  if (extras.team_id) posthog.group('team', extras.team_id)
}

export function capture(event, properties) {
  posthog.capture(event, properties)
}

export function captureScreenView(screen) {
  if (!screen) return

  const now = Date.now()
  if (currentScreen && currentScreen !== screen) {
    posthog.capture('$pageleave', {
      $current_url: screenUrl(currentScreen),
      $pathname: `/${currentScreen}`,
      screen: currentScreen,
      duration_seconds: durationSecondsSince(screenEnteredAt),
    })
  }
  if (currentScreen === screen) return

  currentScreen = screen
  screenEnteredAt = now
  posthog.capture('$pageview', {
    $current_url: screenUrl(screen),
    $pathname: `/${screen}`,
    screen,
  })
}

export function flushScreenLeave() {
  if (!currentScreen) return
  posthog.capture('$pageleave', {
    $current_url: screenUrl(currentScreen),
    $pathname: `/${currentScreen}`,
    screen: currentScreen,
    duration_seconds: durationSecondsSince(screenEnteredAt),
  })
  currentScreen = null
  screenEnteredAt = null
}

export function resetAnalytics() {
  identifiedId = null
  currentScreen = null
  screenEnteredAt = null
  posthog.reset()
}

export function resetAnalyticsIfIdentified() {
  if (!identifiedId) return
  flushScreenLeave()
  resetAnalytics()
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

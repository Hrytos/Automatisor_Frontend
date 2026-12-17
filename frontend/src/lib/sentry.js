import { createElement, useEffect } from 'react'
import {
  createRoutesFromChildren,
  matchRoutes,
  useLocation,
  useNavigationType,
} from 'react-router-dom'
import * as Sentry from '@sentry/react'
import { brandNavy } from '../tagStyles.js'

const STALE_BUNDLE =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS/i

const EXPECTED_AUTH =
  /invalid or expired|Wait a minute|already has a login|email not confirmed/i

const SENSITIVE_KEYS = new Set([
  'content',
  'messages',
  'signalMeta',
  'prompt',
  'email',
  'password',
  'authorization',
  'cookie',
  'token',
])

let started = false
let consoleErrorPatched = false

/** Set on errors already sent via reportError to avoid duplicate events from the console hook. */
const SENTRY_REPORTED = Symbol('sentryReported')

function scrub(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 4) return
  for (const key of Object.keys(value)) {
    if (SENSITIVE_KEYS.has(key) || SENSITIVE_KEYS.has(key.toLowerCase())) {
      delete value[key]
      continue
    }
    scrub(value[key], depth + 1)
  }
}

/**
 * Many flows catch failures and only console.error (no uncaught throw). Sentry does not
 * see those unless we capture explicitly. Mirror reportError for console.error('…', err).
 */
function installConsoleErrorReporting() {
  if (consoleErrorPatched || typeof console === 'undefined') return
  consoleErrorPatched = true
  const native = console.error.bind(console)
  console.error = (...args) => {
    native(...args)
    if (!started) return
    const err = args.find((arg) => arg instanceof Error)
    if (!err || err[SENTRY_REPORTED]) return
    if (isExpectedAuthError(err)) return
    const lead = args.find((arg) => typeof arg === 'string') || ''
    const text = `${lead}\n${err.message}`
    if (STALE_BUNDLE.test(text)) return
    Sentry.withScope((scope) => {
      scope.setTag('area', 'console.error')
      if (lead) scope.setExtra('console_message', String(lead).slice(0, 240))
      Sentry.captureException(err)
    })
  }
}

export function initSentry() {
  const dsn = String(import.meta.env.VITE_SENTRY_DSN || '').trim()
  if (!dsn || started) return
  started = true

  const release = String(import.meta.env.VITE_SENTRY_RELEASE || '').trim() || undefined
  const environment = import.meta.env.PROD ? 'production' : 'development'

  Sentry.init({
    dsn,
    environment,
    release,
    sendDefaultPii: false,
    tracesSampleRate: 0.1,
    replaysSessionSampleRate: 0.1,
    replaysOnErrorSampleRate: 1,
    integrations: [
      Sentry.reactRouterV7BrowserTracingIntegration({
        useEffect,
        useLocation,
        useNavigationType,
        createRoutesFromChildren,
        matchRoutes,
      }),
      Sentry.replayIntegration({
        maskAllText: true,
        maskAllInputs: true,
      }),
    ],
    beforeSend(event) {
      if (event.tags?.expected === 'true') return null
      const text = [
        event.message,
        ...(event.exception?.values || []).map((value) => value?.value),
      ]
        .filter(Boolean)
        .join('\n')
      if (STALE_BUNDLE.test(text)) return null
      if (event.request) {
        delete event.request.data
        delete event.request.cookies
        if (event.request.headers) {
          delete event.request.headers.Authorization
          delete event.request.headers.authorization
          delete event.request.headers.Cookie
          delete event.request.headers.cookie
        }
      }
      scrub(event.extra)
      scrub(event.contexts)
      return event
    },
  })

  installConsoleErrorReporting()
}

export function isExpectedAuthError(error) {
  return EXPECTED_AUTH.test(String(error?.message || ''))
}

export function wasErrorReported(error) {
  return Boolean(error?.[SENTRY_REPORTED])
}

/**
 * Report a caught failure (required for handled errors — Sentry will not auto-capture them).
 * Context is ids and an area name, never chat text or research.
 */
export function reportError(error, context = {}) {
  if (!started) return
  const area = context.area ? String(context.area) : 'app'
  const expected = context.expected === true
  const safe = {}
  for (const [key, value] of Object.entries(context)) {
    if (key === 'area' || key === 'expected') continue
    if (SENSITIVE_KEYS.has(key)) continue
    if (value == null) continue
    const kind = typeof value
    if (kind === 'string' || kind === 'number' || kind === 'boolean') safe[key] = value
  }
  Sentry.withScope((scope) => {
    scope.setTag('area', area)
    if (expected) scope.setTag('expected', 'true')
    scope.setContext('automatisor', safe)
    scope.addBreadcrumb({
      category: area,
      level: 'error',
      message: area,
    })
    const exception = error instanceof Error ? error : new Error(String(error?.message || error || 'Unknown error'))
    exception[SENTRY_REPORTED] = true
    Sentry.captureException(exception)
  })
}

export function setSentryUser({ userId, teamId, orgId, isSuperAdmin } = {}) {
  if (!started || !userId) return
  Sentry.setUser({ id: String(userId) })
  Sentry.setTag('team_id', teamId ? String(teamId) : '')
  Sentry.setTag('org_id', orgId ? String(orgId) : '')
  Sentry.setTag('is_super_admin', isSuperAdmin ? 'true' : 'false')
}

export function clearSentryUser() {
  if (!started) return
  Sentry.setUser(null)
}

function CrashScreen() {
  return createElement(
    'div',
    {
      style: {
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        fontFamily: 'Inter, sans-serif',
        color: brandNavy,
      },
    },
    createElement(
      'div',
      { style: { maxWidth: 420 } },
      createElement('h1', { style: { fontSize: 22, marginBottom: 8 } }, 'Something broke while loading Automatisor.'),
      createElement(
        'p',
        { style: { marginBottom: 16 } },
        'Reload the page. If it keeps happening, the failure has been recorded.',
      ),
      createElement(
        'button',
        {
          type: 'button',
          onClick: () => window.location.reload(),
          style: {
            background: brandNavy,
            color: '#fff',
            border: 'none',
            borderRadius: 8,
            padding: '8px 14px',
            cursor: 'pointer',
          },
        },
        'Reload',
      ),
    ),
  )
}

export function SentryErrorBoundary({ children }) {
  return createElement(Sentry.ErrorBoundary, { fallback: CrashScreen }, children)
}

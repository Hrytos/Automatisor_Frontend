// @ts-nocheck
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

export function withSetPasswordParam(url: string) {
  try {
    const parsed = new URL(url)
    parsed.searchParams.set('setPassword', '1')
    return parsed.toString()
  } catch {
    return url
  }
}

function isUserNotFound(error: unknown) {
  const code = String((error as { code?: string })?.code || '')
  const message = String((error as { message?: string })?.message || '')
  return code === 'user_not_found' || /user.*not found/i.test(message)
}

/** Try the next link type (e.g. invite → recovery). */
function isRetryableLinkError(error: unknown) {
  if (isUserNotFound(error)) return true
  const message = String((error as { message?: string })?.message || '')
  return /already registered|already been registered|user already/i.test(message)
}

function authErrorMessage(error: unknown, step: string) {
  if (!error) return `${step} failed`
  const e = error as { status?: number; statusCode?: number; code?: string; message?: string }
  const status = e.status || e.statusCode || ''
  const code = e.code || ''
  const message = e.message || 'unknown error'
  return [step, status, code, message].filter(Boolean).join(': ')
}

async function generateLinkForDestinations(
  admin: SupabaseClient,
  email: string,
  types: string[],
  destinations: string[],
) {
  const seen = new Set<string>()
  let lastMessage = ''

  for (const type of types) {
    seen.clear()
    for (const dest of destinations) {
      if (!dest || seen.has(dest)) continue
      seen.add(dest)
      const result = await admin.auth.admin.generateLink({
        type,
        email,
        options: { redirectTo: dest },
      })
      if (result.data?.properties?.action_link) return result.data.properties.action_link
      lastMessage = authErrorMessage(result.error, `generateLink ${type}`)
      if (!isRetryableLinkError(result.error)) {
        throw new Error(lastMessage)
      }
    }
  }

  throw new Error(lastMessage || 'Failed to create auth link.')
}

/** After admin approve — user may already exist in Auth. */
export async function createSetPasswordLink(
  admin: SupabaseClient,
  email: string,
  redirectTo: string,
  appUrl: string,
) {
  const candidates = [
    redirectTo,
    withSetPasswordParam(appUrl),
    'https://app.automatisor.com/?setPassword=1',
  ]
  return generateLinkForDestinations(admin, email, ['recovery', 'invite'], candidates)
}

/**
 * New self-serve signup — Auth user may not exist yet.
 * Use invite (not signup): admin generateLink signup requires a password upfront.
 */
export async function createSignupConfirmLink(
  admin: SupabaseClient,
  email: string,
  redirectTo: string,
  appUrl: string,
) {
  const candidates = [
    redirectTo,
    withSetPasswordParam(appUrl),
    'https://app.automatisor.com/?setPassword=1',
  ]
  return generateLinkForDestinations(admin, email, ['invite', 'recovery'], candidates)
}

export function escapeHtml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

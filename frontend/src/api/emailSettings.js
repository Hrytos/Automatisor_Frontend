/**
 * Settings → Email settings. Each person has their own, saved on
 * automatisor_team.email_settings under their user id (scripts/migrate_team_email_settings.sql).
 * Empty fields mean "let Automatisor decide". Backend: backend/app/domain/email_settings.py.
 */
import { apiPost } from '../lib/apiClient.js'
import { getTeamId } from '../lib/teamId.js'

export { EMAIL_LENGTHS } from '../lib/replyDraftShared.js'

export const EMAIL_TONES = ['Friendly', 'Professional', 'Direct', 'Consultative']
export const EMAIL_FORMALITY = ['Casual', 'Balanced', 'Formal']

export const EMPTY_EMAIL_SETTINGS = {
  tone: '',
  formality: '',
  length: '',
  greeting: '',
  signOff: '',
  signature: '',
  bookingLink: '',
  avoidWords: [],
  otherNotes: '',
}

function text(value) {
  return String(value ?? '').trim()
}

export function normalizeEmailSettings(raw) {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const out = { ...EMPTY_EMAIL_SETTINGS }
  for (const key of Object.keys(EMPTY_EMAIL_SETTINGS)) {
    out[key] = Array.isArray(EMPTY_EMAIL_SETTINGS[key])
      ? (Array.isArray(value[key]) ? value[key] : []).map(text).filter(Boolean)
      : String(value[key] ?? '')
  }
  return out
}

/** My email settings for the current team. Before the migration runs this is the empty set. */
export async function getEmailSettings() {
  return normalizeEmailSettings(await apiPost('/email-settings/get', { teamId: await getTeamId() }))
}

export async function saveEmailSettings(settings) {
  const value = normalizeEmailSettings(settings)
  return normalizeEmailSettings(await apiPost('/email-settings/save', { teamId: await getTeamId(), settings: value }))
}

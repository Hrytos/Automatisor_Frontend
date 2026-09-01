/** Dev/demo bypass OTP — only these automatisor_user rows. */
export const SPECIAL_OTP_USER_IDS = [
  'a34c1aaa-594c-46a3-91fe-2b0a053ae777',
  '4636763b-05d0-4f8c-a7c0-32bdf26aaf5e',
  '7329d48a-e603-414f-87cb-6a0791eb3a9b',
]

/** @deprecated Use SPECIAL_OTP_USER_IDS / isSpecialOtpUser */
export const SPECIAL_OTP_USER_ID = SPECIAL_OTP_USER_IDS[0]

/** 6-digit code — override with VITE_SPECIAL_OTP_CODE in .env.local */
export const SPECIAL_OTP_CODE = String(import.meta.env.VITE_SPECIAL_OTP_CODE || '847291').trim()

export function isSpecialOtpUser(userId) {
  return SPECIAL_OTP_USER_IDS.includes(String(userId || '').trim())
}

export function isSpecialOtpCode(token) {
  return String(token || '').trim() === SPECIAL_OTP_CODE
}

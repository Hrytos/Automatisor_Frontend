/** Dev/demo bypass OTP for a single automatisor_user row. */
export const SPECIAL_OTP_USER_ID = 'a34c1aaa-594c-46a3-91fe-2b0a053ae777'

/** 6-digit code — override with VITE_SPECIAL_OTP_CODE in .env.local */
export const SPECIAL_OTP_CODE = String(import.meta.env.VITE_SPECIAL_OTP_CODE || '847291').trim()

export function isSpecialOtpCode(token) {
  return String(token || '').trim() === SPECIAL_OTP_CODE
}

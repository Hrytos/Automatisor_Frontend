const ZIP_RE = /^[A-Za-z0-9][A-Za-z0-9 -]{1,19}$/

/** Empty string when city and ZIP are usable. Shared by signup and profile. */
export function userLocationError(city, zipCode) {
  const cityValue = String(city || '').trim()
  const zipValue = String(zipCode || '').trim()
  if (!cityValue) return 'Enter your city.'
  if (cityValue.length > 80) return 'City is too long.'
  if (!zipValue) return 'Enter your ZIP code.'
  if (!ZIP_RE.test(zipValue)) return 'Enter a valid ZIP code.'
  return ''
}

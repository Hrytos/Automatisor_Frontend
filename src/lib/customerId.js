/**
 * POC tenant key — set once in .env.local as VITE_ABM_CHAT_CUSTOMER_ID.
 * Used to scope ABM_poc rows, Ask sessions, and the Facilities directory.
 */
export function getCustomerId() {
  const id = String(import.meta.env.VITE_ABM_CHAT_CUSTOMER_ID || '').trim()
  if (!id) {
    throw new Error(
      'Missing VITE_ABM_CHAT_CUSTOMER_ID in .env.local (restart Vite after adding it)',
    )
  }
  return id
}

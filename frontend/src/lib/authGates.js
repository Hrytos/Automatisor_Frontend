/** Product inbox flag is still false. A successful email code sets it; this does not send a confirmation mail. */
export function needsProductEmailVerified(session, abmUser) {
  return Boolean(session && abmUser && !abmUser.email_verified)
}

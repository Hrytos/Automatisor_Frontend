import { Crisp } from 'crisp-sdk-web'

let didInit = false
let identifiedId = null
let visibilityHooksBound = false

function websiteId() {
  return String(import.meta.env.VITE_CRISP_WEBSITE_ID || '').trim()
}

function hideCrispWhenClosed() {
  if (Crisp.chat.isChatOpened()) return
  Crisp.chat.hide()
}

function bindCrispVisibilityHooks() {
  if (visibilityHooksBound) return
  visibilityHooksBound = true

  Crisp.session.onLoaded(() => {
    // Hide the launcher after load; skip if the user already opened Support.
    window.setTimeout(() => hideCrispWhenClosed(), 0)
  })

  Crisp.chat.onChatClosed(() => {
    Crisp.chat.hide()
  })
}

export function isCrispEnabled() {
  return Boolean(websiteId())
}

export function initCrisp() {
  const id = websiteId()
  if (!id || didInit) return
  didInit = true
  Crisp.configure(id, { autoload: true })
  Crisp.setZIndex(10000)
  bindCrispVisibilityHooks()
}

export function identifyCrispUser(user, extras = {}) {
  if (!isCrispEnabled() || !user?.user_id) return
  if (!didInit) initCrisp()

  const email = String(user.email || '').trim()
  if (email) Crisp.user.setEmail(email)

  const nickname = String(user.full_name || '').trim()
  if (nickname) Crisp.user.setNickname(nickname)

  const data = { user_id: user.user_id }
  if (user.org_id) data.org_id = user.org_id
  if (extras.team_id) data.team_id = extras.team_id
  if (extras.is_super_admin) data.is_super_admin = true
  Crisp.session.setData(data)

  identifiedId = user.user_id
}

export function openCrispChat() {
  if (!isCrispEnabled()) {
    console.warn('[crisp] VITE_CRISP_WEBSITE_ID is missing; support chat is disabled')
    return false
  }
  if (!didInit) initCrisp()
  // Must show before open when the widget was hidden; hide again on chat:closed.
  Crisp.chat.show()
  Crisp.chat.open()
  return true
}

export function resetCrispIfIdentified() {
  if (!isCrispEnabled() || !identifiedId) return
  Crisp.session.reset()
  identifiedId = null
}

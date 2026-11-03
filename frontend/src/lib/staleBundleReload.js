/**
 * After a deploy, the build's hashed file names change. A tab that was open before the
 * deploy then asks for files that no longer exist ("Failed to fetch dynamically imported
 * module"). The fix is to load the new version, so reload the page once.
 *
 * A reload is allowed at most once every RELOAD_WINDOW_MS, so a genuine outage (the file
 * is missing even on a fresh load) cannot trap the user in a reload loop.
 */
const STORAGE_KEY = 'automatisor.staleBundleReloadAt'
const RELOAD_WINDOW_MS = 60_000

const STALE_MESSAGE =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS/i

function reloadOnce() {
  try {
    const last = Number(sessionStorage.getItem(STORAGE_KEY) || 0)
    if (Date.now() - last < RELOAD_WINDOW_MS) return false
    sessionStorage.setItem(STORAGE_KEY, String(Date.now()))
  } catch {
    // Storage blocked: still reload, but only this one time per page load.
    if (window.__staleBundleReloaded) return false
    window.__staleBundleReloaded = true
  }
  window.location.reload()
  return true
}

export function installStaleBundleReload() {
  // Vite fires this when a lazily loaded file or its CSS cannot be fetched.
  window.addEventListener('vite:preloadError', (event) => {
    if (reloadOnce()) event.preventDefault()
  })

  // Plain `await import(...)` failures that do not go through Vite's preload helper.
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason
    const message = String(reason?.message || reason || '')
    if (STALE_MESSAGE.test(message) && reloadOnce()) event.preventDefault()
  })
}

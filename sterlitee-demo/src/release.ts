import { useSyncExternalStore } from 'react'

// A tab left open across a release keeps running the old code. The build stamps index.html and version.json with one id.
export const STALE_SAVE = 'This tab is from before an update. Reload, then save again.'
const READ_EVERY = 10 * 60_000
const ON_RETURN = 60_000

export const runningRelease = () => (typeof document === 'undefined' ? '' : document.querySelector?.<HTMLMetaElement>('meta[name="release"]')?.content ?? '')
// False under the dev server and in tests, which have no release id.
export const releaseKnown = () => runningRelease() !== ''

export const SETTINGS_LOADING = 'The settings are still loading. Try again in a moment.'
// True once this session has read the CRM settings from the server; until then the screen may hold defaults.
export const settingsRead = { current: false }
export const settingsSavable = () => !releaseKnown() || settingsRead.current

let outdated = false
let lastRead = 0
let answeredAt = -Infinity
let reading: Promise<boolean> | null = null
const listeners = new Set<() => void>()

async function read(): Promise<boolean> {
  lastRead = Date.now()
  try {
    const response = await fetch('./version.json', { cache: 'no-store', signal: AbortSignal.timeout(2000) })
    const { release } = await response.json() as { release?: unknown }
    if (typeof release === 'string' && release && release !== runningRelease()) {
      outdated = true
      listeners.forEach(listener => listener())
    }
  } catch {
    // Unreadable is not outdated.
  }
  return outdated
}

// Calls made together share one read, so their callers carry on in the order they asked.
// maxAge: an answer younger than this will do.
export function isOutdated(maxAge = 0): Promise<boolean> {
  if (outdated || !releaseKnown() || (!reading && Date.now() - answeredAt < maxAge)) return Promise.resolve(outdated)
  return (reading ??= read().finally(() => { reading = null; answeredAt = Date.now() }))
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
export const useOutdated = () => useSyncExternalStore(subscribe, () => outdated, () => outdated)

// Reads when the tab comes back into view (at most once a minute), when a chunk fails, and every ten minutes while visible.
export function watchRelease(): () => void {
  if (!releaseKnown()) return () => {}
  const check = () => { if (document.visibilityState === 'visible' && navigator.onLine !== false) void isOutdated() }
  const timer = setInterval(() => { if (Date.now() - lastRead >= READ_EVERY) check() }, 60_000)
  const returned = () => { if (Date.now() - lastRead >= ON_RETURN) check() }
  document.addEventListener('visibilitychange', returned)
  window.addEventListener('vite:preloadError', check)
  return () => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', returned)
    window.removeEventListener('vite:preloadError', check)
  }
}

import { useEffect, useState } from 'react'
import { doc, onSnapshot, waitForPendingWrites } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { auth, db, functions } from '../firebase'
import { noteSignOut, type SignOutReason } from './signOutReason'

// Idle and longest-session sign-out, and the device's server session (functions/src/security/sessions.ts).
export const IDLE_WARNING_MS = 60_000
export const LIMIT_WARNING_MS = 5 * 60_000
export const HEARTBEAT_MS = 5 * 60_000
// How long a save in progress can hold a sign-out.
const SAVE_WAIT_MS = 60_000
const ACTIVITY_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll']

export type SessionLimits = { idleMinutes: number; maxHours: number }
export type SessionCheck = { state: 'ok' | 'warn' | 'expired'; reason: 'idle' | 'limit'; left: number }
export type DeviceSession = { deviceId: string; label: string; firstSeen: string; lastSeen: string; endedAt: string | null }

// Clock times, not timer counts, so a laptop that slept is judged correctly on waking.
export function checkSession(now: number, lastActivity: number, signedInAt: number, limits: SessionLimits): SessionCheck {
  const idle = lastActivity + limits.idleMinutes * 60_000 - now
  const limit = signedInAt + limits.maxHours * 3_600_000 - now
  const reason = limit <= idle ? 'limit' : 'idle'
  if (Math.min(idle, limit) <= 0) return { state: 'expired', reason, left: 0 }
  if (reason === 'idle' && idle <= IDLE_WARNING_MS) return { state: 'warn', reason, left: idle }
  // Longer notice: nothing extends this one, so there must be time to save.
  if (limit <= LIMIT_WARNING_MS) return { state: 'warn', reason: 'limit', left: limit }
  return { state: 'ok', reason, left: Math.min(idle, limit) }
}

// Mirrors the server: an end in a later second than the sign-in ends it; a newer sign-in is not ended.
export const isEndedSince = (endedAt: unknown, authSeconds: number) => typeof endedAt === 'string' && Math.floor(Date.parse(endedAt) / 1000) > authSeconds

let memoryId = ''
export function deviceId(): string {
  try {
    const stored = localStorage.getItem('crm.deviceId')
    if (stored) return stored
  } catch { /* blocked storage: one id per page */ }
  memoryId ||= crypto.randomUUID()
  try { localStorage.setItem('crm.deviceId', memoryId) } catch { /* as above */ }
  return memoryId
}

export function deviceLabel(agent: string): string {
  const browser = /Edg\//.test(agent) ? 'Edge' : /Chrome\//.test(agent) ? 'Chrome' : /Firefox\//.test(agent) ? 'Firefox' : /Safari\//.test(agent) ? 'Safari' : 'Browser'
  const system = /Android/.test(agent) ? 'Android' : /iPhone|iPad/.test(agent) ? 'iOS' : /Windows/.test(agent) ? 'Windows' : /Mac OS/.test(agent) ? 'macOS' : /Linux/.test(agent) ? 'Linux' : 'unknown system'
  return `${browser} on ${system}`
}

const call = <TIn, TOut>(name: string) => async (data: TIn): Promise<TOut> => (await httpsCallable<TIn, TOut>(functions, name)(data)).data
export const listSessions = (email?: string) => call<{ email?: string }, { sessions: DeviceSession[] }>('sessionList')(email ? { email } : {}).then(result => result.sessions)
export const endSession = (target: { deviceId?: string; all?: true; email?: string }) => call<typeof target, { ended: number }>('sessionEnd')(target)
const registerSession = () => call<{ deviceId: string; label: string }, { ended: boolean }>('sessionRegister')({ deviceId: deviceId(), label: deviceLabel(navigator.userAgent) })

const clockText = (ms: number) => { const seconds = Math.ceil(ms / 1000); return seconds > 60 ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : `${seconds} s` }
export const warningText = (check: SessionCheck) => (check.reason === 'idle'
  ? `No activity: you will be signed out in ${clockText(check.left)}.`
  : `Your session ends in ${clockText(check.left)}. Save your work, then sign in again.`)

// A plain element, not a dialog: it must not block the form the person is trying to save.
function warningBar(onStay: () => void) {
  let bar: HTMLElement | null = null
  let text: HTMLElement
  let stay: HTMLButtonElement
  return {
    show(check: SessionCheck) {
      if (!bar) {
        bar = document.createElement('div')
        bar.className = 'sync-toast'
        bar.setAttribute('role', 'alert')
        text = document.createElement('span')
        stay = document.createElement('button')
        stay.type = 'button'
        stay.className = 'toast-act'
        stay.textContent = 'Stay signed in'
        stay.addEventListener('click', onStay)
        bar.append(text, stay)
        document.body.appendChild(bar)
      }
      text.textContent = warningText(check)
      stay.hidden = check.reason !== 'idle'
    },
    hide() { bar?.remove(); bar = null },
  }
}

// local: a portal account, which has no device register; only this browser's idle and longest-session limits apply.
export type SessionOptions = { limits: () => SessionLimits | null; onSignOut: () => void; local?: boolean }

// Runs for one signed-in account until the returned stop(). A failed session call never signs anyone out.
export function watchSession(uid: string, options: { current: SessionOptions }): () => void {
  const key = `crm.activity:${uid}`
  // synced: the clock difference with the server is known.
  let signedIn: { at: number; seconds: number; synced: boolean } | null = null
  const opened = Date.now()
  // Last movement while there were no limits: kept apart so it cannot hide an older stored time.
  let touched = 0
  let settingUp = false
  let marked = 0
  let leaving = false
  let stopped = false
  let off = () => {}

  const stored = () => { try { return Number(localStorage.getItem(key)) || 0 } catch { return 0 } }
  // Any tab's activity counts. A stored time older than this sign-in belongs to an earlier one; a later one than now is a wrong clock.
  const usable = () => { const at = stored(); return at <= Date.now() ? at : 0 }
  const lastActivity = () => Math.max(usable(), marked, signedIn?.at ?? 0)
  const mark = (now: number) => { marked = now; try { localStorage.setItem(key, String(now)) } catch { /* this tab only */ } }
  const check = () => {
    const limits = options.current.limits()
    if (!signedIn || !limits) return null
    const { at, synced } = signedIn
    const judge = () => checkSession(Date.now(), lastActivity(), at, synced ? limits : { ...limits, maxHours: Infinity })
    if (touched) {
      // Limits that arrive just after opening judge the older stored time first; an exempt desk turned on later counts its last touch.
      if (Date.now() - opened >= limits.idleMinutes * 60_000 || judge().state !== 'expired') mark(touched)
      touched = 0
    }
    return judge()
  }
  const saving = () => document.querySelector('button[aria-busy="true"], a[aria-busy="true"]') !== null

  const leave = (reason: SignOutReason, by = Date.now() + SAVE_WAIT_MS) => {
    if (leaving || stopped) return
    leaving = true
    bar.hide()
    const go = () => {
      if (stopped) return
      if (saving() && Date.now() <= by) return void setTimeout(go, 1000)
      // Writes already made reach the server first, unless it cannot be reached.
      void Promise.race([waitForPendingWrites(db).catch(() => {}), new Promise(resolve => setTimeout(resolve, 10_000))]).then(() => {
        if (stopped) return
        noteSignOut(reason)
        options.current.onSignOut()
      })
    }
    go()
  }
  const tick = () => {
    if (leaving) return
    const now = check()
    if (now?.state === 'warn') return bar.show(now)
    if (now?.state !== 'expired') return bar.hide()
    if (now.reason !== 'limit') return leave('idle')
    // The longest-session limit waits a little for someone in the middle of something; activity cannot extend it.
    const by = signedIn!.at + options.current.limits()!.maxHours * 3_600_000 + SAVE_WAIT_MS
    if (Date.now() <= by && (saving() || Date.now() - lastActivity() < 10_000)) return
    leave('limit', by)
  }
  const onActivity = () => {
    if (!signedIn) return
    const limits = options.current.limits()
    if (!limits) { touched = Date.now(); return }
    const now = check()
    // The first movement after sleep must not revive an idle session, whichever limit ran out first.
    if (Date.now() - lastActivity() >= limits.idleMinutes * 60_000) return tick()
    if (Date.now() - marked > 5000 || now?.state === 'warn') mark(Date.now())
  }
  const bar = warningBar(() => { mark(Date.now()); tick() })
  const beat = () => { if (!options.current.local) void registerSession().then(result => { if (result.ended) leave('remote') }, () => {}) }

  // A token that could not be read (or refreshed) at first is tried again when the network may be back.
  const retry = () => { if (signedIn?.synced) beat(); else void setup() }

  ACTIVITY_EVENTS.forEach(name => window.addEventListener(name, onActivity, { capture: true, passive: true }))
  document.addEventListener('visibilitychange', tick)
  window.addEventListener('online', retry)
  const ticker = setInterval(tick, 1000)
  const heartbeat = setInterval(retry, HEARTBEAT_MS)

  async function setup() {
    const user = auth.currentUser
    if (!user || settingUp) return
    settingUp = true
    // A fresh token also tells how far this device's clock is from the server's.
    const fresh = await user.getIdTokenResult(true).then(token => ({ token, skew: Date.now() - Date.parse(token.issuedAtTime) }), () => null)
    const token = fresh?.token ?? await user.getIdTokenResult().catch(() => null)
    settingUp = false
    if (!token || stopped) return
    const first = !signedIn
    const authTime = Date.parse(token.authTime)
    const seconds = Math.floor(authTime / 1000)
    signedIn = { at: authTime + (fresh?.skew ?? 0), seconds, synced: fresh !== null }
    if (!usable()) mark(Date.now())
    if (first && !options.current.local) off = onSnapshot(doc(db, 'user_sessions', uid, 'devices', deviceId()), snapshot => { if (isEndedSince(snapshot.data()?.endedAt, seconds)) leave('remote') }, () => {})
    beat()
    tick()
  }
  void setup()

  return () => {
    stopped = true
    off()
    bar.hide()
    clearInterval(ticker)
    clearInterval(heartbeat)
    ACTIVITY_EVENTS.forEach(name => window.removeEventListener(name, onActivity, { capture: true }))
    document.removeEventListener('visibilitychange', tick)
    window.removeEventListener('online', retry)
  }
}

// limits() returns null while the settings are not there yet, or for an exempt account.
export function useSession(active: boolean, limits: SessionOptions['limits'], onSignOut: () => void, local = false): void {
  const [latest] = useState(() => ({ current: { limits, onSignOut, local } as SessionOptions }))
  latest.current = { limits, onSignOut, local }
  const uid = auth.currentUser?.uid
  useEffect(() => {
    if (!active || !uid) return
    return watchSession(uid, latest)
  }, [active, uid, latest])
}

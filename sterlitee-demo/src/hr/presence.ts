import { useEffect, useRef } from 'react'
import { doc, getDoc, setDoc, updateDoc } from 'firebase/firestore'
import { db } from '../firebase'

export const PING_INTERVAL_MS = 5 * 60 * 1000
const IST_OFFSET_MS = 330 * 60 * 1000

// Attendance days are IST calendar days regardless of the device's time zone.
export const istDate = (now: number): string => new Date(now + IST_OFFSET_MS).toISOString().slice(0, 10)

export type PingState = { visible: boolean; lastInputAt: number; lastWriteAt: number }

// Present means the tab is visible and the user touched it in the last 5 minutes; writes are throttled to one per 5 minutes.
export function shouldPing(state: PingState, now: number): boolean {
  if (!state.visible) return false
  if (now - state.lastInputAt > PING_INTERVAL_MS) return false
  return state.lastWriteAt === 0 || now - state.lastWriteAt >= PING_INTERVAL_MS
}

const INPUT_EVENTS = ['pointerdown', 'keydown', 'touchstart', 'scroll'] as const

async function writePing(email: string, now: number, first: boolean) {
  const date = istDate(now)
  const ref = doc(db, 'hr_presence', `${email}_${date}`)
  if (first && !(await getDoc(ref)).exists()) return setDoc(ref, { email, date, firstPing: now, lastPing: now })
  return updateDoc(ref, { lastPing: now }).catch(() => setDoc(ref, { email, date, firstPing: now, lastPing: now }))
}

// Sessions persist across days, so presence is pinged on load, on returning to the tab and every minute while the user is active.
export function usePresence(email: string | null) {
  const state = useRef<PingState>({ visible: true, lastInputAt: Date.now(), lastWriteAt: 0 })
  const first = useRef(true)
  useEffect(() => {
    if (!email) return
    const current = state.current
    const tick = () => {
      current.visible = document.visibilityState === 'visible'
      const now = Date.now()
      if (!shouldPing(current, now)) return
      current.lastWriteAt = now
      const isFirst = first.current
      first.current = false
      // A failed ping is retried on the next tick, not surfaced: attendance is derived from many signals.
      writePing(email, now, isFirst).catch(() => { current.lastWriteAt = 0 })
    }
    const touch = () => { current.lastInputAt = Date.now() }
    INPUT_EVENTS.forEach(name => window.addEventListener(name, touch, { passive: true }))
    document.addEventListener('visibilitychange', tick)
    const timer = window.setInterval(tick, 60 * 1000)
    tick()
    return () => {
      INPUT_EVENTS.forEach(name => window.removeEventListener(name, touch))
      document.removeEventListener('visibilitychange', tick)
      window.clearInterval(timer)
    }
  }, [email])
}

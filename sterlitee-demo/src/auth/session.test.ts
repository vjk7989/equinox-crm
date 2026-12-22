import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const remote = vi.hoisted(() => ({ register: (() => Promise.resolve({ data: { ended: false } })) as () => Promise<unknown>, device: (() => undefined) as (data: object) => void, authTime: 0 }))
vi.mock('../firebase', () => ({ db: {}, functions: {}, auth: { currentUser: { uid: 'u1', getIdTokenResult: () => Promise.resolve({ authTime: new Date(remote.authTime).toUTCString(), issuedAtTime: new Date(Date.now()).toUTCString() }) } } }))
vi.mock('firebase/functions', () => ({ httpsCallable: () => () => remote.register() }))
vi.mock('firebase/firestore', () => ({ doc: () => ({}), waitForPendingWrites: () => Promise.resolve(), onSnapshot: (_ref: unknown, next: (snapshot: unknown) => void) => { remote.device = data => next({ data: () => data }); return () => undefined } }))

import { checkSession, deviceLabel, isEndedSince, watchSession } from './session'

const MINUTE = 60_000
const LIMITS = { idleMinutes: 30, maxHours: 12 }

describe('checkSession', () => {
  const at = (idleFor: number, age: number) => checkSession(100_000_000, 100_000_000 - idleFor, 100_000_000 - age, LIMITS)
  it('warns 60 s before the idle limit and expires at it', () => {
    expect(at(28 * MINUTE, 28 * MINUTE).state).toBe('ok')
    expect(at(29 * MINUTE, 29 * MINUTE)).toMatchObject({ state: 'warn', reason: 'idle' })
    expect(at(30 * MINUTE, 30 * MINUTE)).toMatchObject({ state: 'expired', reason: 'idle' })
  })
  it('counts the longest session from sign-in, however active, with five minutes notice', () => {
    expect(at(0, 12 * 60 * MINUTE - 5 * MINUTE)).toMatchObject({ state: 'warn', reason: 'limit' })
    expect(at(0, 12 * 60 * MINUTE)).toMatchObject({ state: 'expired', reason: 'limit' })
  })
})

describe('isEndedSince', () => {
  it('ends only for an end later than this sign-in', () => {
    const signIn = Math.floor(Date.parse('2026-12-22T10:00:00Z') / 1000)
    expect(isEndedSince('2026-12-22T10:00:01Z', signIn)).toBe(true)
    expect(isEndedSince('2026-12-22T10:00:00.900Z', signIn)).toBe(false)
    expect(isEndedSince('2026-12-21T10:00:00Z', signIn)).toBe(false)
    expect(isEndedSince(null, signIn)).toBe(false)
  })
  it('names the device', () => {
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0) AppleWebKit Chrome/130 Safari/537')).toBe('Chrome on Windows')
  })
})

describe('watchSession', () => {
  let stored: Map<string, string>
  let listeners: Map<string, () => void>
  let busy: boolean
  let bar: { textContent: string }[]
  const signOut = vi.fn()
  let stop = () => {}
  const start = async (limits: typeof LIMITS | null = LIMITS) => {
    stop = watchSession('u1', { current: { limits: () => limits, onSignOut: signOut } })
    await vi.advanceTimersByTimeAsync(0)
  }
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse('2026-12-22T10:00:00Z') })
    remote.authTime = Date.now()
    remote.register = () => Promise.resolve({ data: { ended: false } })
    stored = new Map()
    listeners = new Map()
    busy = false
    bar = []
    signOut.mockClear()
    const element = () => { const node = { textContent: '', setAttribute: () => {}, addEventListener: () => {}, append: () => {}, remove: () => {} }; bar.push(node); return node }
    vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) })
    vi.stubGlobal('navigator', { userAgent: 'Chrome/1 Windows' })
    vi.stubGlobal('window', { addEventListener: (name: string, run: () => void) => void listeners.set(name, run), removeEventListener: () => {} })
    vi.stubGlobal('document', { createElement: element, body: { appendChild: () => {} }, querySelector: () => (busy ? {} : null), addEventListener: () => {}, removeEventListener: () => {} })
  })
  afterEach(() => { stop(); vi.useRealTimers(); vi.unstubAllGlobals() })

  it('signs out after the idle limit, with a warning first', async () => {
    await start()
    await pass(29 * MINUTE + 1000)
    expect(bar.some(node => node.textContent.startsWith('No activity'))).toBe(true)
    expect(signOut).not.toHaveBeenCalled()
    await pass(MINUTE)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
  it('activity in another tab keeps this one signed in', async () => {
    await start()
    await pass(20 * MINUTE)
    stored.set('crm.activity:u1', String(Date.now()))
    await pass(20 * MINUTE)
    expect(signOut).not.toHaveBeenCalled()
  })
  it('the first movement after sleep does not revive the session', async () => {
    await start()
    vi.setSystemTime(Date.now() + 60 * MINUTE)
    listeners.get('pointermove')!()
    await pass(100)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
  it('waits for a save to finish before the longest-session sign-out', async () => {
    await start({ idleMinutes: 1440, maxHours: 1 })
    busy = true
    await pass(61 * MINUTE)
    expect(signOut).not.toHaveBeenCalled()
    busy = false
    await pass(2000)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
  it('failed or missing session calls never sign anyone out', async () => {
    remote.register = () => Promise.reject(new Error('not-found'))
    await start()
    await pass(11 * MINUTE)
    expect(signOut).not.toHaveBeenCalled()
  })
  it('signs out when the server says ended, or the device document is ended', async () => {
    await start(null)
    remote.device({ endedAt: new Date(Date.now() - 86_400_000).toISOString() })
    await pass(100)
    expect(signOut).not.toHaveBeenCalled()
    remote.device({ endedAt: new Date(Date.now() + 2000).toISOString() })
    await pass(100)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
  it('an ended heartbeat signs out, and an exempt account has no time limits', async () => {
    await start(null)
    await pass(24 * 60 * MINUTE)
    expect(signOut).not.toHaveBeenCalled()
    remote.register = () => Promise.resolve({ data: { ended: true } })
    await pass(6 * MINUTE)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
})

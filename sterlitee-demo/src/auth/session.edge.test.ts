import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from './miniRender.testutil'

type Token = { authTime: string; issuedAtTime: string }
const remote = vi.hoisted(() => ({
  register: vi.fn(), token: vi.fn(), writes: vi.fn(), off: vi.fn(), paths: [] as string[],
  subscribers: [] as { next: (snapshot: unknown) => void; error: (error: unknown) => void }[],
  auth: { currentUser: null as null | { uid: string; getIdTokenResult: (force?: boolean) => Promise<unknown> } },
}))
vi.mock('react', async original => (await import('./miniRender.testutil')).miniHooks(await original<typeof import('react')>()))
vi.mock('../firebase', () => ({ db: {}, functions: {}, auth: remote.auth }))
vi.mock('firebase/functions', () => ({ httpsCallable: (_functions: unknown, name: string) => (data: unknown) => remote.register(name, data) }))
vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, ...path: string[]) => { remote.paths.push(path.join('/')); return {} },
  waitForPendingWrites: () => remote.writes(),
  onSnapshot: (_ref: unknown, next: (snapshot: unknown) => void, error: (error: unknown) => void) => { remote.subscribers.push({ next, error }); return remote.off },
}))

import { DEFAULT_SECURITY } from '../../functions/src/security/securitySettingsLib'
import { checkSession, deviceId, deviceLabel, isEndedSince, useSession, warningText, watchSession, type SessionLimits } from './session'

const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE
const LIMITS: SessionLimits = { idleMinutes: 30, maxHours: 12 }
const START = Date.parse('2026-12-22T10:00:00Z')
const KEY = 'crm.activity:u1'

type Listener = (event?: unknown) => void
const target = () => {
  const listeners = new Map<string, Set<Listener>>()
  return {
    addEventListener: (name: string, run: Listener) => void (listeners.get(name) ?? listeners.set(name, new Set()).get(name)!).add(run),
    removeEventListener: (name: string, run: Listener) => void listeners.get(name)?.delete(run),
    fire: (name: string) => listeners.get(name)?.forEach(run => run({})),
    count: () => [...listeners.values()].reduce((total, runs) => total + runs.size, 0),
  }
}
type Node = { tag: string; textContent: string; hidden?: boolean; children: Node[]; click: () => void; shown: boolean }

let stored: Map<string, string>
let win: ReturnType<typeof target>
let page: ReturnType<typeof target>
let bars: Node[]
let busy: boolean
let serverOffset: number // device clock minus server clock
let signedInAt: number // server time
const signOut = vi.fn()
const options = { current: { limits: (): SessionLimits | null => LIMITS, onSignOut: signOut as () => void } }
let stop = () => {}

const freshToken = (): Token => ({ authTime: new Date(signedInAt).toUTCString(), issuedAtTime: new Date(Date.now() - serverOffset).toUTCString() })
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const start = async (uid = 'u1') => { stop = watchSession(uid, options); await pass(0) }
const shownBar = () => bars.filter(node => node.shown).slice(-1)[0]
// Keeps moving the mouse for a while.
const active = async (ms: number, every = 2 * SECOND) => { for (let done = 0; done < ms && !signOut.mock.calls.length; done += every) { win.fire('pointermove'); await pass(every) } }

beforeEach(() => {
  vi.useFakeTimers({ now: START })
  stored = new Map(); win = target(); page = target(); bars = []; busy = false; serverOffset = 0; signedInAt = START
  remote.subscribers.length = 0; remote.paths.length = 0
  signOut.mockReset(); remote.off.mockReset()
  remote.register.mockReset().mockResolvedValue({ data: { ended: false } })
  remote.token.mockReset().mockImplementation(() => Promise.resolve(freshToken()))
  remote.writes.mockReset().mockResolvedValue(undefined)
  remote.auth.currentUser = { uid: 'u1', getIdTokenResult: force => remote.token(force) }
  options.current = { limits: () => LIMITS, onSignOut: signOut }
  vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) })
  vi.stubGlobal('navigator', { userAgent: 'Chrome/1 Windows' })
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', {
    ...page,
    querySelector: () => (busy ? {} : null),
    body: { appendChild: (node: Node) => { node.shown = true; bars.push(node) } },
    createElement: (tag: string) => {
      let clicked = () => {}
      const node = { tag, textContent: '', children: [] as Node[], shown: false, setAttribute: () => {}, addEventListener: (_name: string, run: () => void) => { clicked = run }, click: () => clicked(), append: (...items: Node[]) => { node.children.push(...items) }, remove: () => { node.shown = false } }
      return node
    },
  })
})
afterEach(() => { stop(); stop = () => {}; vi.useRealTimers(); vi.unstubAllGlobals() })

describe('checkSession boundaries', () => {
  const at = (idleFor: number, age: number, limits = LIMITS) => checkSession(START, START - idleFor, START - age, limits)
  it('defaults are 30 minutes and 12 hours', () => expect(DEFAULT_SECURITY).toMatchObject({ idleMinutes: 30, maxHours: 12, deskTimeout: false }))
  it.each([
    [29 * MINUTE - 1, HOUR, 'ok', 'idle'], [29 * MINUTE, HOUR, 'warn', 'idle'], [30 * MINUTE - 1, HOUR, 'warn', 'idle'], [30 * MINUTE, HOUR, 'expired', 'idle'],
    [0, 12 * HOUR - 5 * MINUTE - 1, 'ok', 'limit'], [0, 12 * HOUR - 5 * MINUTE, 'warn', 'limit'], [0, 12 * HOUR - 1, 'warn', 'limit'], [0, 12 * HOUR, 'expired', 'limit'],
    [28 * MINUTE, 12 * HOUR - 3 * MINUTE, 'warn', 'limit'], [29.5 * MINUTE, 12 * HOUR - 3 * MINUTE, 'warn', 'idle'],
  ] as const)('idle %i ms, age %i ms is %s', (idle, age, state, reason) => {
    const result = at(idle, age)
    expect(result.state).toBe(state)
    if (state !== 'ok') expect(result.reason).toBe(reason)
  })
  it('works at both ends of the admin range', () => {
    expect(at(MINUTE, MINUTE, { idleMinutes: 1, maxHours: 1 }).state).toBe('expired')
    expect(at(1438 * MINUTE, 1438 * MINUTE, { idleMinutes: 1440, maxHours: 168 }).state).toBe('ok')
  })
  it('words the warning for each reason', () => {
    expect(warningText({ state: 'warn', reason: 'idle', left: 59_001 })).toBe('No activity: you will be signed out in 60 s.')
    expect(warningText({ state: 'warn', reason: 'limit', left: 300_000 })).toContain('ends in 5:00.')
    expect(warningText({ state: 'warn', reason: 'limit', left: 61_000 })).toContain('1:01')
  })
})

describe('device helpers', () => {
  it.each([undefined, null, '', 'junk', 5, {}, new Date()])('an unusable ended marker (%s) never ends a session', marker => expect(isEndedSince(marker, 0)).toBe(false))
  it('keeps one id the server accepts, also when storage is blocked', () => {
    const id = deviceId()
    expect(id).toMatch(/^[\w-]{8,64}$/)
    expect(deviceId()).toBe(id)
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } })
    expect(deviceId()).toBe(deviceId())
  })
  it.each([
    ['Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537 Edg/130', 'Edge on Windows'], ['Mozilla/5.0 (X11; Linux) Gecko Firefox/130', 'Firefox on Linux'],
    ['Mozilla/5.0 (Linux; Android 14) Chrome/130 Safari/537', 'Chrome on Android'], ['Mozilla/5.0 (iPhone; CPU like Mac OS X) Version/17 Safari/604', 'Safari on iOS'], ['', 'Browser on unknown system'],
  ])('%s', (agent, label) => expect(deviceLabel(agent)).toBe(label))
})

describe('warnings', () => {
  it('idle: 60 s ahead with a button that keeps the session', async () => {
    await start()
    await pass(29 * MINUTE - SECOND)
    expect(shownBar()).toBeUndefined()
    await pass(2 * SECOND)
    const [, stay] = shownBar()!.children
    expect(stay.textContent).toBe('Stay signed in')
    expect(stay.hidden).toBe(false)
    stay.click()
    expect(shownBar()).toBeUndefined()
    await pass(28 * MINUTE)
    expect(signOut).not.toHaveBeenCalled()
  })
  it('longest session: 5 minutes ahead without the button', async () => {
    options.current.limits = () => ({ idleMinutes: 1440, maxHours: 1 })
    await start()
    await pass(55 * MINUTE + SECOND)
    const [text, stay] = shownBar()!.children
    expect(text.textContent).toContain('Your session ends in')
    expect(stay.hidden).toBe(true)
    await pass(5 * MINUTE)
    expect(signOut).toHaveBeenCalledTimes(1)
    expect(shownBar()).toBeUndefined()
  })
  it('activity in another tab takes the warning down', async () => {
    await start()
    await pass(29 * MINUTE + 10 * SECOND)
    expect(shownBar()).toBeDefined()
    stored.set(KEY, String(Date.now()))
    await pass(SECOND)
    expect(shownBar()).toBeUndefined()
  })
})

describe('longest session', () => {
  it('cannot be extended by staying active', async () => {
    options.current.limits = () => ({ idleMinutes: 1440, maxHours: 1 })
    await start()
    await pass(59 * MINUTE)
    await active(20 * MINUTE)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
  it('a reload or a new tab keeps the original sign-in time', async () => {
    signedInAt = START - 12 * HOUR + 2 * MINUTE
    stored.set(KEY, String(START))
    await start()
    expect(shownBar()!.children[0].textContent).toContain('Your session ends in')
    await pass(2 * MINUTE + 2 * SECOND)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
  it('a fresh sign-in starts again, whatever an earlier session stored', async () => {
    stored.set(KEY, String(START - 3 * 24 * HOUR))
    await start()
    await pass(28 * MINUTE)
    expect(signOut).not.toHaveBeenCalled()
    expect(shownBar()).toBeUndefined()
  })
})

describe('sleep, clocks and slow tabs', () => {
  it('ends an idle session on the first tick after waking', async () => {
    await start()
    vi.setSystemTime(START + 9 * HOUR)
    page.fire('visibilitychange')
    await pass(0)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
  it('a movement as the first event after waking does not revive a session past both limits', async () => {
    signedInAt = START - 11.9 * HOUR
    stored.set(KEY, String(START))
    await start()
    vi.setSystemTime(START + 2 * HOUR)
    await active(5 * MINUTE)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
  it('a movement while the settings are still loading does not revive an idle session', async () => {
    signedInAt = START - 3 * HOUR
    stored.set(KEY, String(START - 2 * HOUR))
    options.current.limits = () => null
    await start()
    win.fire('pointermove')
    await pass(2 * SECOND)
    options.current.limits = () => LIMITS
    await pass(2 * SECOND)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
  it('a throttled background tab stays in while another tab is used', async () => {
    await start()
    for (let minute = 1; minute <= 90; minute++) {
      stored.set(KEY, String(START + minute * MINUTE))
      vi.setSystemTime(START + minute * MINUTE)
      page.fire('visibilitychange')
    }
    await pass(0)
    expect(signOut).not.toHaveBeenCalled()
  })
  it.each([26 * HOUR, -26 * HOUR])('a device clock that is wrong by %i ms from the start changes nothing', async offset => {
    serverOffset = offset
    signedInAt = START - offset
    await start()
    await pass(28 * MINUTE)
    expect(signOut).not.toHaveBeenCalled()
    await pass(3 * MINUTE)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
  it('a wrong device clock while the token refresh fails signs nobody out', async () => {
    serverOffset = 13 * HOUR
    signedInAt = START - serverOffset - 10 * MINUTE
    stored.set(KEY, String(START))
    remote.token.mockImplementation((force?: boolean) => (force ? Promise.reject(new Error('auth/network-request-failed')) : Promise.resolve(freshToken())))
    await start()
    await pass(MINUTE)
    expect(signOut).not.toHaveBeenCalled()
  })
  it('activity stored while the clock was a day ahead does not switch the idle limit off', async () => {
    signedInAt = START - HOUR
    stored.set(KEY, String(START + 24 * HOUR))
    await start()
    await pass(40 * MINUTE)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
})

describe('waiting for a save', () => {
  it('idle: waits for the save, then signs out once', async () => {
    await start()
    busy = true
    await pass(31 * MINUTE)
    expect(signOut).not.toHaveBeenCalled()
    busy = false
    await pass(2 * SECOND)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
  it.each([
    ['idle', { idleMinutes: 5, maxHours: 12 }], ['longest-session', { idleMinutes: 1440, maxHours: 1 }],
  ])('%s: a button stuck on busy does not hold the session open for good', async (_name, limits) => {
    options.current.limits = () => limits
    await start()
    busy = true
    await pass(2 * HOUR)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
  it('a remote end is not held off for good by a button stuck on busy', async () => {
    await start()
    busy = true
    remote.subscribers[0].next({ data: () => ({ endedAt: new Date(Date.now() + 5000).toISOString() }) })
    await pass(20 * MINUTE)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
  it('offline: queued writes that never finish hold it for 10 s only', async () => {
    remote.writes.mockReturnValue(new Promise(() => {}))
    options.current.limits = () => ({ idleMinutes: 5, maxHours: 12 })
    await start()
    await pass(5 * MINUTE + 9 * SECOND)
    expect(signOut).not.toHaveBeenCalled()
    await pass(3 * SECOND)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
  it('a failed queue check does not block it', async () => {
    remote.writes.mockRejectedValue(new Error('x'))
    await start()
    await pass(30 * MINUTE + SECOND)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
})

describe('settings changing while signed in', () => {
  it('a shorter idle limit counts from the last activity', async () => {
    await start()
    await pass(10 * MINUTE)
    options.current.limits = () => ({ idleMinutes: 5, maxHours: 12 })
    await pass(2 * SECOND)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
  it('a longer idle limit takes the warning down', async () => {
    await start()
    await pass(29 * MINUTE + 10 * SECOND)
    options.current.limits = () => ({ idleMinutes: 60, maxHours: 12 })
    await pass(SECOND)
    expect(shownBar()).toBeUndefined()
    await pass(20 * MINUTE)
    expect(signOut).not.toHaveBeenCalled()
  })
  it('an exempt desk has no limits; turning the setting on counts from its last touch', async () => {
    options.current.limits = () => null
    await start()
    await pass(40 * HOUR)
    expect(shownBar()).toBeUndefined()
    expect(signOut).not.toHaveBeenCalled()
    win.fire('touchstart')
    options.current.limits = () => ({ idleMinutes: 30, maxHours: 168 })
    await pass(28 * MINUTE)
    expect(signOut).not.toHaveBeenCalled()
    await pass(3 * MINUTE)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
})

describe('session calls and remote end', () => {
  it.each(['functions/not-found', 'functions/unavailable', 'functions/permission-denied', 'functions/internal'])('%s signs nobody out', async code => {
    remote.register.mockRejectedValue(Object.assign(new Error('x'), { code }))
    await start()
    remote.subscribers[0].error(new Error('permission-denied'))
    win.fire('online')
    await pass(28 * MINUTE)
    expect(signOut).not.toHaveBeenCalled()
  })
  it('a call that never answers signs nobody out', async () => {
    remote.register.mockReturnValue(new Promise(() => {}))
    await start()
    await pass(28 * MINUTE)
    expect(signOut).not.toHaveBeenCalled()
  })
  it('watches and registers this device only', async () => {
    await start()
    expect(remote.paths).toEqual([`user_sessions/u1/devices/${deviceId()}`])
    expect(remote.register).toHaveBeenCalledWith('sessionRegister', { deviceId: deviceId(), label: 'Chrome on Windows' })
    remote.subscribers[0].next({ data: () => undefined })
    remote.subscribers[0].next({ data: () => ({ endedAt: null }) })
    await pass(SECOND)
    expect(signOut).not.toHaveBeenCalled()
  })
  it('the old end marker does not touch a new sign-in, and one new end signs out once', async () => {
    await start()
    remote.subscribers[0].next({ data: () => ({ endedAt: new Date(START - SECOND).toISOString() }) })
    await pass(SECOND)
    expect(signOut).not.toHaveBeenCalled()
    remote.register.mockResolvedValue({ data: { ended: true } })
    remote.subscribers[0].next({ data: () => ({ endedAt: new Date(START + 5000).toISOString() }) })
    win.fire('online')
    await pass(10 * MINUTE)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
  it('compares the end marker with server time, not the wrong device clock', async () => {
    serverOffset = 26 * HOUR
    signedInAt = START - serverOffset
    await start()
    remote.subscribers[0].next({ data: () => ({ endedAt: new Date(signedInAt + 60_000).toISOString() }) })
    await pass(SECOND)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
  it('an ended device that was offline is signed out when it comes back', async () => {
    remote.register.mockRejectedValue(new Error('offline'))
    await start()
    remote.register.mockResolvedValue({ data: { ended: true } })
    win.fire('online')
    await pass(0)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
  it('limits start once the network is back when the token could not be read at first', async () => {
    remote.token.mockRejectedValue(new Error('auth/network-request-failed'))
    await start()
    remote.token.mockImplementation(() => Promise.resolve(freshToken()))
    win.fire('online')
    await pass(45 * MINUTE)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
})

describe('clean-up', () => {
  it('stop removes every listener, timer, subscription and the warning', async () => {
    await start()
    await pass(29 * MINUTE + SECOND)
    expect(win.count()).toBeGreaterThan(0)
    stop()
    expect([win.count(), page.count(), vi.getTimerCount()]).toEqual([0, 0, 0])
    expect(remote.off).toHaveBeenCalledTimes(1)
    expect(shownBar()).toBeUndefined()
    await pass(HOUR)
    expect(signOut).not.toHaveBeenCalled()
  })
  it('stopped before the token arrives: nothing is subscribed or registered', async () => {
    let arrive: (token: Token) => void = () => {}
    remote.token.mockReturnValue(new Promise(resolve => { arrive = resolve }))
    await start()
    stop()
    arrive(freshToken())
    await pass(MINUTE)
    expect(remote.subscribers).toHaveLength(0)
    expect(remote.register).not.toHaveBeenCalled()
  })
  it('stopped while a call or a save is pending: the next account is not signed out', async () => {
    let answer: (value: unknown) => void = () => {}
    remote.register.mockReturnValue(new Promise(resolve => { answer = resolve }))
    await start()
    busy = true
    await pass(31 * MINUTE)
    stop()
    busy = false
    answer({ data: { ended: true } })
    await pass(MINUTE)
    expect(signOut).not.toHaveBeenCalled()
  })
  it('accounts on one browser do not share activity', async () => {
    stored.set('crm.activity:other', String(START + 29 * MINUTE))
    await start()
    await pass(30 * MINUTE + SECOND)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
})

describe('useSession', () => {
  it('watches only while active and uses the newest limits and handler', async () => {
    let on = false
    let limits: SessionLimits | null = null
    const later = vi.fn()
    let handler: () => void = signOut
    function Probe() { useSession(on, () => limits, handler); return null }
    const view = mount(() => createElement(Probe))
    stop = view.unmount
    await pass(0)
    expect(remote.subscribers).toHaveLength(0)
    on = true
    view.refresh()
    await pass(HOUR)
    expect(remote.subscribers).toHaveLength(1)
    limits = LIMITS
    handler = later
    view.refresh()
    await pass(2 * SECOND)
    expect(signOut).not.toHaveBeenCalled()
    expect(later).toHaveBeenCalledTimes(1)
    on = false
    view.refresh()
    expect(win.count()).toBe(0)
  })
  // Another tab signing in as someone else changes auth.currentUser here with no signed-out step in between.
  it('moves to the new account when the user changes in place', async () => {
    function Probe() { useSession(true, () => LIMITS, signOut); return null }
    const view = mount(() => createElement(Probe))
    stop = view.unmount
    await pass(0)
    remote.auth.currentUser = { uid: 'u2', getIdTokenResult: force => remote.token(force) }
    view.refresh()
    await pass(0)
    expect(remote.off).toHaveBeenCalledTimes(1)
    expect(remote.paths.slice(-1)[0]).toContain('user_sessions/u2/')
  })
})

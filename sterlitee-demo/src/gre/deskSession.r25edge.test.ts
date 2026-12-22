import type { ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// main.tsx wires the desk's limits into useSession; the captured options drive the real watchSession on a fake clock.
const state = vi.hoisted(() => ({
  hooks: false, role: 'desk', effects: [] as (() => void)[], rendered: null as unknown, reply: null as unknown, failed: false,
  session: null as null | { active: boolean; limits: () => unknown; onSignOut: () => void }, signOut: vi.fn(async () => {}), configCalls: 0, store: new Map<string, string>(),
}))
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual, default: actual,
    useState: (init: unknown) => (state.hooks ? [typeof init === 'function' ? (init as () => unknown)() : init, vi.fn()] : actual.useState(init)),
    useEffect: (effect: () => void, deps?: unknown[]) => (state.hooks ? void state.effects.push(effect) : actual.useEffect(effect, deps)),
  }
})
vi.mock('react-dom/client', () => ({ createRoot: () => ({ render: (element: unknown) => { state.rendered = element } }) }))
vi.mock('./../App', () => ({ default: () => null }))
vi.mock('./../auth/Login', () => ({ Login: () => null, ChangePassword: () => null }))
vi.mock('./../auth/googleAuth', () => ({ useGoogleAuth: () => ({ status: 'signedIn', email: 'desk@x.com', error: '', mustChangePassword: false, providers: ['password'], signOut: state.signOut }) }))
vi.mock('./../auth/activityLog', () => ({ logEvent: vi.fn() }))
vi.mock('./useDeskRole', () => ({ DESK_REFUSED: '', useDeskRole: () => state.role }))
vi.mock('./GreDeskApp', () => ({ GreDeskApp: () => null }))
vi.mock('./../portal/portalClient', () => ({ isPortalHash: () => false, usePortalClaim: () => false }))
vi.mock('./../theme', () => ({ applyStoredTheme: () => {} }))
vi.mock('./../monitoring', () => ({ ErrorBoundary: () => null, startMonitoring: () => {} }))
for (const sheet of ['./../styles.css', './../styles/crm-core.css', './../styles/mobile-shell.css', './../styles/mobile-record.css', './../styles/mobile-admin.css']) vi.doMock(sheet, () => ({}))
vi.mock('./greApi', () => ({ greConfig: async () => { state.configCalls++; if (state.failed) throw new Error('offline'); return state.reply } }))
vi.mock('firebase/firestore', () => ({ doc: () => ({}), onSnapshot: () => () => {}, waitForPendingWrites: async () => {} }))
vi.mock('firebase/functions', () => ({ httpsCallable: () => async () => ({ data: { ended: false } }) }))
vi.mock('./../firebase', () => {
  const token = async () => ({ authTime: new Date(START).toISOString(), issuedAtTime: new Date(START).toISOString() })
  return { db: {}, functions: {}, auth: { currentUser: { uid: 'desk', getIdTokenResult: token } } }
})
vi.mock('./../auth/session', async importOriginal => ({
  ...(await importOriginal<object>()),
  useSession: (active: boolean, limits: () => unknown, onSignOut: () => void) => { state.session = { active, limits, onSignOut } },
}))

const START = Date.parse('2026-12-22T04:00:00.000Z')
const MINUTE = 60_000
const element = () => ({ className: '', textContent: '', hidden: false, type: '', setAttribute() {}, addEventListener() {}, append() {}, remove() {}, appendChild() {} })
vi.stubGlobal('document', { getElementById: element, createElement: element, querySelector: () => null, addEventListener() {}, removeEventListener() {}, body: element() })
vi.stubGlobal('window', { location: { hash: '' }, addEventListener() {}, removeEventListener() {} })
vi.stubGlobal('localStorage', { getItem: (key: string) => state.store.get(key) ?? null, setItem: (key: string, value: string) => void state.store.set(key, value) })

await import('../main')
const { watchSession } = await import('../auth/session')

type Element = ReactElement<Record<string, any>>
const call = (node: Element) => (node.type as (props: unknown) => Element)(node.props)
let stop = () => {}
// Signs the desk in with this greConfig reply and starts its session watch.
async function desk(reply: unknown, failed = false) {
  Object.assign(state, { hooks: true, reply, failed, effects: [] })
  const root = (state.rendered as Element).props.children.props.children.props.children as Element
  call(call(root))
  state.effects.forEach(effect => effect())
  await vi.advanceTimersByTimeAsync(0)
  if (state.session!.active) stop = watchSession('desk', { current: state.session as never })
  await vi.advanceTimersByTimeAsync(0)
}
const limits = (over: Record<string, unknown> = {}) => ({ security: { idleMinutes: 5, maxHours: 1, deskTimeout: true, ...over } })

beforeEach(() => {
  vi.useFakeTimers({ now: START })
  state.store.clear()
  state.signOut.mockClear()
  Object.assign(state, { role: 'desk', configCalls: 0, session: null })
})
afterEach(() => { stop(); stop = () => {}; vi.useRealTimers() })

describe('GRE desk session limits', () => {
  it.each([
    ['deskTimeout false', limits({ deskTimeout: false })], ['an old server without the fields', { categories: {}, phoneLength: 10 }],
    ['security null', { security: null }], ['deskTimeout as text', limits({ deskTimeout: 'true' })],
  ])('%s: never signed out, even after two days idle', async (_name, reply) => {
    await desk(reply)
    expect(state.session!.limits()).toBeNull()
    await vi.advanceTimersByTimeAsync(48 * 60 * MINUTE)
    expect(state.signOut).not.toHaveBeenCalled()
  })
  it('a failed greConfig leaves the desk exempt', async () => {
    await desk(null, true)
    await vi.advanceTimersByTimeAsync(48 * 60 * MINUTE)
    expect(state.signOut).not.toHaveBeenCalled()
  })
  it('deskTimeout true: the idle limit signs out once, not before', async () => {
    await desk(limits())
    await vi.advanceTimersByTimeAsync(5 * MINUTE - 2000)
    expect(state.signOut).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(state.signOut).toHaveBeenCalledTimes(1)
  })
  it('deskTimeout true: the hour limit applies even while the desk is in use', async () => {
    await desk(limits())
    const busy = setInterval(() => state.store.set('crm.activity:desk', String(Date.now())), MINUTE)
    await vi.advanceTimersByTimeAsync(60 * MINUTE - 2000)
    expect(state.signOut).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(20_000)
    clearInterval(busy)
    expect(state.signOut).toHaveBeenCalledTimes(1)
  })
  it('staff sessions neither call greConfig nor use the desk limits', async () => {
    state.role = 'staff'
    await desk(limits())
    expect(state.configCalls).toBe(0)
    expect(state.session!.active).toBe(false)
  })
})

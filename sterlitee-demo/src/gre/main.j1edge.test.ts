import { isValidElement, type ReactElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// J1.2 edges: Root mounts only the desk for a gre-desk session and the CRM unchanged for everyone else.
const state = vi.hoisted(() => ({
  hooks: false,
  role: 'loading' as string,
  effects: [] as Array<() => void>,
  rendered: null as unknown,
  auth: null as unknown,
  logEvent: vi.fn(),
}))
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    default: actual,
    useState: (initial: unknown) => (state.hooks ? [initial, vi.fn()] : actual.useState(initial)),
    useEffect: (effect: () => void, deps?: unknown[]) => (state.hooks ? void state.effects.push(effect) : actual.useEffect(effect, deps)),
  }
})
vi.mock('react-dom/client', () => ({ createRoot: () => ({ render: (element: unknown) => { state.rendered = element } }) }))
vi.mock('./../App', () => ({ default: function App() { return null } }))
vi.mock('./../auth/Login', () => ({ Login: function Login() { return null }, ChangePassword: function ChangePassword() { return null } }))
vi.mock('./../auth/googleAuth', () => ({ useGoogleAuth: () => state.auth }))
vi.mock('./../auth/activityLog', () => ({ logEvent: state.logEvent }))
vi.mock('./useDeskRole', () => ({ DESK_REFUSED: 'GRE desk accounts sign in with username and password.', useDeskRole: () => state.role }))
vi.mock('./GreDeskApp', () => ({ GreDeskApp: function GreDeskApp() { return null } }))
vi.mock('./../theme', () => ({ applyStoredTheme: () => {} }))
vi.mock('./../monitoring', () => ({ ErrorBoundary: function ErrorBoundary() { return null }, startMonitoring: () => {} }))
vi.mock('./../styles.css', () => ({}))
vi.mock('./../styles/mobile-shell.css', () => ({}))
vi.mock('./../styles/mobile-record.css', () => ({}))
vi.mock('./../styles/mobile-admin.css', () => ({}))

;(globalThis as { document?: unknown }).document = { getElementById: () => ({}) }
await import('../main')
const App = (await import('../App')).default
const { Login, ChangePassword } = await import('../auth/Login')
const { GreDeskApp } = await import('./GreDeskApp')

type El = ReactElement<Record<string, unknown>>
const child = (element: El): El => element.props.children as El
// StrictMode > ErrorBoundary > PortalGate > Root
const RootElement = () => child(child(child(state.rendered as El)))
const callComponent = (element: El): El | null => (element.type as (props: unknown) => El | null)(element.props)

const makeAuth = (over: Record<string, unknown> = {}) => ({
  status: 'signedIn', email: 'desk@x.com', error: '', mustChangePassword: false, providers: ['password'],
  signIn: vi.fn(), signInWithLogin: vi.fn(), changePassword: vi.fn(), linkGoogle: vi.fn(), signOut: vi.fn(async () => {}), ...over,
})
const renderRoot = () => { state.hooks = true; state.effects = []; return callComponent(RootElement()) }
const renderSigned = (role: string, auth = makeAuth()) => {
  state.auth = auth
  state.role = role
  const signed = renderRoot() as El
  const onRefused = vi.fn()
  state.effects = []
  const out = callComponent({ ...signed, props: { ...signed.props, onRefused } } as El)
  for (const effect of state.effects) effect()
  return { out, onRefused, auth }
}
const lazyTarget = async (element: El) => {
  const payload = (element.type as unknown as { _payload: { _result: () => Promise<{ default: unknown }> } })._payload
  return (await payload._result()).default
}

beforeEach(() => { state.logEvent.mockClear(); state.role = 'loading' })

describe('Root routing', () => {
  it('signed out shows Login; mustChangePassword shows ChangePassword before any role routing', () => {
    state.auth = makeAuth({ status: 'signedOut' })
    expect((renderRoot() as El).type).toBe(Login)
    state.auth = makeAuth({ mustChangePassword: true })
    state.role = 'desk'
    expect((renderRoot() as El).type).toBe(ChangePassword)
  })
  it('auth loading renders nothing', () => {
    state.auth = makeAuth({ status: 'loading' })
    expect(renderRoot()).toBeNull()
  })
  it('a gre-desk role mounts only the lazy GreDeskApp, never App', async () => {
    const { out, auth } = renderSigned('desk')
    expect(isValidElement(out)).toBe(true)
    const inner = child(out as El)
    expect(inner.type).not.toBe(App)
    expect(await lazyTarget(inner)).toBe(GreDeskApp)
    ;(inner.props.onSignOut as () => void)()
    expect(auth.signOut).toHaveBeenCalled()
  })
  it('the desk login is logged to activity_log so accessSync marks it Active', () => {
    renderSigned('desk')
    expect(state.logEvent).toHaveBeenCalledWith('login', expect.objectContaining({ email: 'desk@x.com' }))
  })
  it('a refused desk session renders nothing, shows the message and signs out', () => {
    const { out, onRefused, auth } = renderSigned('refused')
    expect(out).toBeNull()
    expect(onRefused).toHaveBeenCalledWith('GRE desk accounts sign in with username and password.')
    expect(auth.signOut).toHaveBeenCalled()
    expect(state.logEvent).not.toHaveBeenCalled()
  })
  it('loading the role renders neither app', () => {
    const { out, auth } = renderSigned('loading')
    expect(out).toBeNull()
    expect(auth.signOut).not.toHaveBeenCalled()
  })
  it('every other role gets App unchanged, with no desk login log', () => {
    const auth = makeAuth({ email: 'exec@x.com', providers: ['google.com'] })
    const { out, onRefused } = renderSigned('staff', auth)
    expect((out as El).type).toBe(App)
    expect((out as El).props).toMatchObject({ email: 'exec@x.com', onSignOut: auth.signOut, onLinkGoogle: null })
    expect(onRefused).toHaveBeenCalledWith('')
    expect(state.logEvent).not.toHaveBeenCalled()
    expect(auth.signOut).not.toHaveBeenCalled()
  })
  it('a password-only staff user still gets the link-Google option', () => {
    const auth = makeAuth({ email: 'exec@x.com', providers: ['password'] })
    expect((renderSigned('staff', auth).out as El).props.onLinkGoogle).toBe(auth.linkGoogle)
  })
})

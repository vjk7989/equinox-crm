import { createElement as h, type ReactElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '../auth/miniRender.testutil'

const api = vi.hoisted(() => {
  const win = { location: { hash: '', href: 'https://crm.example.invalid/' }, addEventListener: () => {}, removeEventListener: () => {} }
  Object.assign(globalThis, { window: win, document: { getElementById: () => ({}) } })
  return { win, root: null as unknown, listeners: new Set<(user: unknown) => void>() }
})
vi.mock('react', async original => {
  const actual = await original<typeof import('react')>()
  const hooks = (await import('../auth/miniRender.testutil')).miniHooks(actual)
  // Lazy pages show the file they would load.
  const lazy = (load: () => unknown) => { const file = /portal\/PartnerApp|portal\/PortalApp|gre\/GreDeskApp/.exec(String(load))?.[0] ?? 'unknown'; return () => `[${file}]` }
  const all = { ...hooks, lazy, Suspense: actual.Fragment, StrictMode: actual.Fragment }
  return { ...all, default: all }
})
vi.mock('react-dom/client', () => ({ createRoot: () => ({ render: (element: unknown) => { api.root = element } }) }))
vi.mock('firebase/auth', () => ({ onAuthStateChanged: (_: unknown, listener: (user: unknown) => void) => { api.listeners.add(listener); return () => api.listeners.delete(listener) } }))
vi.mock('firebase/firestore', () => ({}))
vi.mock('firebase/functions', () => ({ httpsCallable: () => async () => ({}) }))
vi.mock('../firebase', () => ({ auth: {}, db: {}, functions: {}, app: { options: {} } }))
vi.mock('../App', () => ({ default: () => '[staff app]' }))
vi.mock('../lazyPage', () => ({ reloadOnStale: () => {} }))
vi.mock('../auth/Login', () => ({ Login: () => '[staff sign-in]', ChangePassword: () => '[change password]' }))
vi.mock('../auth/googleAuth', () => ({ useGoogleAuth: () => ({ status: 'allowed', email: 'staff@example.invalid', providers: [], mustChangePassword: false }) }))
vi.mock('../auth/activityLog', () => ({ logEvent: () => {} }))
vi.mock('../auth/session', () => ({ HEARTBEAT_MS: 1, useSession: () => {} }))
vi.mock('../gre/useDeskRole', () => ({ DESK_REFUSED: '', useDeskRole: () => 'crm' }))
vi.mock('../gre/greApi', () => ({ greConfig: async () => ({}) }))
vi.mock('../theme', () => ({ applyStoredTheme: () => {} }))
vi.mock('../monitoring', () => ({ startMonitoring: () => {}, ErrorBoundary: ({ children }: { children: unknown }) => children }))
await import('../main')

const STAFF_PAGES = ['', '#/dashboard', '#/leads', '#/partners', '#/crm-settings', '#/commissions']
const token = (claims: Record<string, unknown>) => ({ getIdTokenResult: async () => ({ claims }) })
const later = (claims: Record<string, unknown>) => { let finish = () => {}; const wait = new Promise<void>(resolve => { finish = resolve }); return { user: { getIdTokenResult: async () => { await wait; return { claims } } }, finish: () => finish() } }
const start = (hash: string) => { api.win.location.hash = hash; api.listeners.clear(); return mount(() => h('div', null, api.root as ReactElement)) }
const send = (user: unknown) => api.listeners.forEach(listener => listener(user))
const show = async (hash: string, user: unknown) => { const view = start(hash); send(user); await view.settle(); return view.text() }

beforeEach(() => { api.listeners.clear() })

describe('who gets which app', () => {
  it('a partner login gets only the partner portal at every staff address', async () => {
    for (const hash of [...STAFF_PAGES, '#/portal']) expect(await show(hash, token({ portalPartnerId: 'p1' }))).toBe('[portal/PartnerApp]')
  })
  it('a partner claim wins over any other claim, and an empty one still never opens the staff app', async () => {
    expect(await show('#/leads', token({ portalPartnerId: 'p1', portalCustomerId: 'c1', admin: true }))).toBe('[portal/PartnerApp]')
    expect(await show('#/leads', token({ portalPartnerId: '' }))).toBe('[portal/PartnerApp]')
  })
  it('a staff login never opens the partner portal, whatever the address', async () => {
    for (const hash of STAFF_PAGES) expect(await show(hash, token({}))).toBe('[staff app]')
    expect(await show('#/portal', token({}))).toBe('[portal/PortalApp]')
    for (const portalPartnerId of [undefined, null, 5, true]) expect(await show('', token({ portalPartnerId }))).toBe('[staff app]')
  })
  it('shows nothing until the account is known, and an unreadable token never opens the staff app', async () => {
    expect(start('#/leads').text()).toBe('')
    expect(await show('#/leads', { getIdTokenResult: () => Promise.reject(new Error('offline')) })).toBe('[portal/PortalApp]')
  })
  it('a buyer keeps the buyer portal', async () => {
    expect(await show('#/leads', token({ portalCustomerId: 'c1' }))).toBe('[portal/PortalApp]')
  })
  it('a slow answer for the staff account before does not put a partner in the staff app', async () => {
    const view = start('#/leads')
    const slow = later({})
    send(slow.user)
    send(token({ portalPartnerId: 'p1' }))
    await view.settle()
    slow.finish()
    await view.settle()
    expect(view.text()).toBe('[portal/PartnerApp]')
  })
})

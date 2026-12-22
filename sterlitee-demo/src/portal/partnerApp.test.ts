import { readFileSync } from 'node:fs'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ call: vi.fn(), signIn: vi.fn(), firestore: vi.fn(), name: '' }))
vi.mock('../firebase', () => ({ auth: { currentUser: { email: 'p-1@partner-login.sterlitee.invalid' } }, db: {}, functions: {} }))
vi.mock('firebase/auth', async importOriginal => ({ ...(await importOriginal<typeof import('firebase/auth')>()), onAuthStateChanged: () => () => {}, signInWithEmailAndPassword: api.signIn, signOut: vi.fn() }))
vi.mock('firebase/functions', () => ({ httpsCallable: (_: unknown, name: string) => (data: unknown) => api.call(name, data) }))
vi.mock('firebase/firestore', () => ({ collection: api.firestore, doc: api.firestore, getDoc: api.firestore, getDocs: api.firestore, onSnapshot: api.firestore, query: api.firestore, where: api.firestore, waitForPendingWrites: api.firestore }))

const { changePartnerPassword, loadPartnerData, registerCustomer, rupeesToPaise } = await import('./partnerClient')
const { PartnerTab } = await import('./PartnerApp')

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const tab = (id: Parameters<typeof PartnerTab>[0]['tab'], data: object) => renderToStaticMarkup(h(PartnerTab, { tab: id, data: { partner: { name: 'Asha', kind: 'cp' }, ...data }, onChanged: () => {} }))
beforeEach(() => { api.call.mockReset(); api.signIn.mockReset(); api.firestore.mockReset() })

describe('partner portal reaches data through callables only', () => {
  it('has no Firestore read, listener, device session or download', () => {
    for (const file of ['./PartnerApp.tsx', './partnerClient.ts']) expect(read(file)).not.toMatch(/firebase\/firestore|firebase\/storage|registerSession|listSessions|download|\.\.\/(App|pages|crm|hr|gre|partners)\b/i)
  })
  it('loading and registering call the portal callables', async () => {
    api.call.mockResolvedValue({ data: {} })
    await loadPartnerData()
    await registerCustomer({ name: 'Ravi', phone: '9876543210', email: '', project: '' })
    expect(api.call.mock.calls.map(call => call[0])).toEqual(['partnerPortalData', 'partnerPortalRegister'])
    expect(api.firestore).not.toHaveBeenCalled()
  })
  it('a portal session starts no register call and no device listener', () => {
    const session = read('../auth/session.ts')
    expect(session).toContain('if (!options.current.local) void registerSession()')
    expect(session).toContain('if (first && !options.current.local) off = onSnapshot(')
    expect(read('./PartnerApp.tsx')).toContain('useSession(mustChange !== null, () => limits.current, signOut, true)')
  })
  it('the staff sign-in hook leaves a partner token alone, and main loads the portal lazily', () => {
    expect(read('../auth/googleAuth.ts')).toContain("if (typeof (await readClaims(user)).portalPartnerId === 'string') return")
    const main = read('../main.tsx')
    expect(main).toMatch(/lazy\(\(\) => import\('\.\/portal\/PartnerApp'\)/)
    expect(main).toContain("if (portalToken === 'partner') return <Suspense fallback={null}><PartnerApp /></Suspense>")
    expect(main).not.toMatch(/^import .*PartnerApp/m)
  })
})

describe('first sign-in password change', () => {
  it('shows the server message and keeps the person signed in when the password is refused', async () => {
    api.call.mockRejectedValue({ code: 'functions/invalid-argument', message: 'Password must be at least 12 characters' })
    expect(await changePartnerPassword('short')).toEqual({ ok: false, error: 'Password must be at least 12 characters', signOut: false })
    expect(api.signIn).not.toHaveBeenCalled()
  })
  it('signs in again with the new password', async () => {
    api.call.mockResolvedValue({ data: {} })
    api.signIn.mockResolvedValue({ user: { getIdTokenResult: async () => ({ claims: { mustChangePassword: false } }) } })
    expect(await changePartnerPassword('a long new password')).toEqual({ ok: true, mustChange: false })
    expect(api.signIn.mock.calls[0].slice(1)).toEqual(['p-1@partner-login.sterlitee.invalid', 'a long new password'])
  })
})

describe('partner tabs', () => {
  it('shows registrations with status and dates, as sent by the server', () => {
    const html = tab('registrations', { registrations: [{ id: 'r1', customerName: 'Ravi', phone: '98xxxxxx10', project: '', submittedAt: '2026-12-01T00:00:00Z', status: 'already-registered', protectedUntil: '', stage: '' }] })
    expect(html).toContain('Already registered')
    expect(html).toContain('98xxxxxx10')
  })
  it('an agency claim shows why it was rejected', () => {
    expect(tab('claims', { claims: [{ id: 'c1', kind: 'invoice', invoiceNo: 'INV-1', invoiceDate: '2026-12-01', amountPaise: 100000, description: '', status: 'rejected', reason: 'Wrong month', billStatus: '', paidPaise: 0 }] })).toContain('Rejected: Wrong month')
  })
  it('amounts are whole paise above zero', () => {
    expect(['1', '1.5', '0', '-1', '1.234', 'x', ''].map(rupeesToPaise)).toEqual([100, 150, null, null, null, null, null])
  })
})

import { createElement as h } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '../auth/miniRender.testutil'

type Token = { claims: Record<string, unknown> }
type FakeUser = { uid: string; email: string; getIdTokenResult: () => Promise<Token> }
const api = vi.hoisted(() => ({
  call: vi.fn(), signIn: vi.fn(), signOut: vi.fn(), signedOut: vi.fn(), listener: null as null | ((user: unknown) => void),
  auth: { currentUser: null as unknown }, limits: null as null | (() => { idleMinutes: number; maxHours: number } | null), local: false,
}))
vi.mock('react', async original => (await import('../auth/miniRender.testutil')).miniHooks(await original<typeof import('react')>()))
vi.mock('../firebase', () => ({ auth: api.auth, db: {}, functions: {} }))
vi.mock('firebase/auth', async original => ({
  ...(await original<typeof import('firebase/auth')>()),
  onAuthStateChanged: (_: unknown, listener: (user: unknown) => void) => { api.listener = listener; return () => { api.listener = null } },
  signInWithEmailAndPassword: api.signIn, signOut: api.signOut,
}))
vi.mock('firebase/functions', () => ({ httpsCallable: (_: unknown, name: string) => (data: unknown) => api.call(name, data) }))
vi.mock('../auth/session', () => ({ useSession: (_: boolean, limits: typeof api.limits, __: unknown, local: boolean) => { api.limits = limits; api.local = local } }))
vi.mock('../auth/signOutReason', async original => ({ ...(await original<typeof import('../auth/signOutReason')>()), noteSignOut: api.signedOut }))

import { PartnerApp, PartnerTab } from './PartnerApp'
import { rupeesToPaise } from './partnerClient'

const LONG = 'Venkatanarasimharajuvaripeta '.repeat(4).trim()
const user = (uid: string, claims: Record<string, unknown> = {}): FakeUser => ({ uid, email: `${uid}@partner-login.example.invalid`, getIdTokenResult: async () => ({ claims: { portalPartnerId: uid, ...claims } }) })
const cp = (over: object = {}) => ({ partner: { name: 'Test Realty', kind: 'cp' }, registrations: [], visits: [], commissions: [], ...over })
const agency = (over: object = {}) => ({ partner: { name: 'Test Agency', kind: 'agency' }, contracts: [], targets: [], claims: [], ...over })
const refuse = (code: string, message = '') => Promise.reject({ code: `functions/${code}`, message })
const calls = (name: string) => api.call.mock.calls.filter(call => call[0] === name).map(call => call[1])
let answers: Record<string, (data: unknown) => Promise<unknown>>

type View = ReturnType<typeof mount>
const signIn = async (view: View, who: FakeUser | null) => { api.auth.currentUser = who; api.listener!(who); await view.settle() }
const open = async (who = user('partner-a')) => { const view = mount(() => h(PartnerApp)); await signIn(view, who); return view }
const type = (view: View, at: number, value: string) => { (view.find(host => host.type === 'input')[at].props.onChange as (event: unknown) => void)({ target: { value } }); view.refresh() }
// Like a browser: a form whose submit button is disabled cannot be submitted.
const submit = async (view: View) => {
  if (view.find(host => host.type === 'button' && host.props.type === 'submit')[0].props.disabled) return
  void (view.find(host => host.type === 'form')[0].props.onSubmit as (event: unknown) => Promise<void>)({ preventDefault() {} })
  view.refresh()
  await view.settle()
}
const tab = (id: Parameters<typeof PartnerTab>[0]['tab'], data: object) => mount(() => h(PartnerTab, { tab: id, data: data as never, onChanged: () => {} }))

beforeEach(() => {
  answers = { partnerPortalData: async () => ({ data: cp() }) }
  api.call.mockReset().mockImplementation((name: string, data: unknown) => (answers[name] ? answers[name](data) : refuse('internal')))
  api.signIn.mockReset()
  api.signOut.mockReset().mockResolvedValue(undefined)
  api.signedOut.mockReset()
  api.auth.currentUser = null
})

describe('partner portal: opening', () => {
  it('shows nothing and asks the server nothing before someone is signed in', async () => {
    const view = mount(() => h(PartnerApp))
    await signIn(view, null)
    expect(view.text()).toBe('')
    expect(api.call).not.toHaveBeenCalled()
  })
  it('a temporary password blocks every record until it is replaced', async () => {
    const view = await open(user('partner-a', { mustChangePassword: true }))
    expect(view.text()).toContain('Set a new password')
    expect(api.call).not.toHaveBeenCalled()
  })
  it('a password reset seen only by the server also opens the change-password page', async () => {
    answers.partnerPortalData = () => refuse('failed-precondition', 'Change your password first')
    expect((await open()).text()).toContain('Set a new password')
  })
  it('a disabled or expired login is signed out and sees no records', async () => {
    answers.partnerPortalData = () => refuse('unauthenticated', 'Sign in again')
    const view = await open()
    expect(api.signOut).toHaveBeenCalledTimes(1)
    expect(view.text()).not.toContain('Customers')
  })
  it('a failed load offers Retry and keeps the person signed in; Retry then works', async () => {
    answers.partnerPortalData = () => refuse('unavailable')
    const view = await open()
    expect(view.text()).toContain("Couldn't reach the server")
    expect(api.signOut).not.toHaveBeenCalled()
    answers.partnerPortalData = async () => ({ data: cp() })
    view.click(view.button('Retry'))
    await view.settle()
    expect(view.text()).toContain('Test Realty')
    expect(view.text()).not.toContain("Couldn't reach the server")
  })
  it('a missing list reads as empty, never as a crash', async () => {
    answers.partnerPortalData = async () => ({ data: { partner: { name: 'Test Realty', kind: 'cp' } } })
    expect((await open()).text()).toContain('You have not registered any customers yet.')
  })
})

describe('partner portal: sign-out limits from the admin', () => {
  it('30 minutes and 12 hours until the server answers, then the sent limits, for this browser only', async () => {
    answers.partnerPortalData = () => new Promise(() => {})
    await open()
    expect(api.limits!()).toMatchObject({ idleMinutes: 30, maxHours: 12 })
    answers.partnerPortalData = async () => ({ data: cp({ security: { idleMinutes: 5, maxHours: 2 } }) })
    await open()
    expect(api.limits!()).toMatchObject({ idleMinutes: 5, maxHours: 2 })
    expect(api.local).toBe(true)
  })
  it('invalid limits fall back to the defaults, never to no limit', async () => {
    for (const security of [undefined, null, {}, { idleMinutes: 0, maxHours: 0 }, { idleMinutes: '5', maxHours: 169 }]) {
      answers.partnerPortalData = async () => ({ data: cp({ security }) })
      await open()
      expect(api.limits!()).toMatchObject({ idleMinutes: 30, maxHours: 12 })
    }
  })
})

describe('partner portal: another partner on the same browser', () => {
  const row = { id: 'r1', customerName: 'Customer Of A', phone: '9000000001', project: '', submittedAt: '2026-12-01', status: 'registered', protectedUntil: '', stage: '' }
  it('signing out removes the first partner from the screen', async () => {
    answers.partnerPortalData = async () => ({ data: cp({ registrations: [row] }) })
    const view = await open()
    expect(view.text()).toContain('Customer Of A')
    await signIn(view, null)
    expect(view.text()).toBe('')
  })
  it('a direct change of account (another tab) does not leave the first partner on the screen', async () => {
    answers.partnerPortalData = async () => ({ data: cp({ registrations: [row] }) })
    const view = await open()
    answers.partnerPortalData = async () => ({ data: { partner: { name: 'Second Partner', kind: 'cp' } } })
    await signIn(view, user('partner-b'))
    expect(view.text()).not.toContain('Customer Of A')
    expect(view.text()).toContain('Second Partner')
  })
})

describe('partner portal: registering a customer', () => {
  const openForm = async () => { const view = await open(); view.click(view.button('Register')); type(view, 0, 'Test Buyer'); type(view, 1, '9000000001'); return view }
  it('needs a name and a phone, not just spaces', async () => {
    const view = await openForm()
    type(view, 0, '   ')
    await submit(view)
    expect(calls('partnerPortalRegister')).toEqual([])
  })
  it('a second submit while the first is running sends nothing', async () => {
    let finish: (value: unknown) => void = () => {}
    answers.partnerPortalRegister = () => new Promise(resolve => { finish = resolve })
    const view = await openForm()
    await submit(view)
    await submit(view)
    finish({ data: { status: 'registered', registeredOn: '2026-12-22' } })
    await view.settle()
    expect(calls('partnerPortalRegister')).toHaveLength(1)
  })
  it('a duplicate shows the date only, whatever else the server sent', async () => {
    answers.partnerPortalRegister = async () => ({ data: { status: 'already-registered', registeredOn: '2026-12-01', protectedUntil: '2027-01-30', partnerName: 'Rival Realty' } })
    const view = await openForm()
    await submit(view)
    expect(view.text()).toContain('Already registered on 01 Dec 2026.')
    expect(view.text()).not.toMatch(/Rival|Protected until 30/)
  })
  it('a failure keeps what was typed', async () => {
    answers.partnerPortalRegister = () => refuse('unavailable')
    const view = await openForm()
    await submit(view)
    expect(view.text()).toContain("Couldn't reach the server")
    expect(view.find(host => host.type === 'input')[0].props.value).toBe('Test Buyer')
  })
  it('a login disabled while the form is open is signed out on submit', async () => {
    answers.partnerPortalRegister = () => refuse('unauthenticated', 'Sign in again')
    const view = await openForm()
    await submit(view)
    expect(api.signOut).toHaveBeenCalledTimes(1)
  })
})

describe('partner portal: agency claims', () => {
  const openClaim = async () => {
    answers.partnerPortalData = async () => ({ data: agency() })
    const view = await open()
    view.click(view.button('New claim'))
    type(view, 0, 'INV-1'); type(view, 1, '2026-12-31'); type(view, 2, '1234.05')
    return view
  }
  it('sends whole paise and the day as picked', async () => {
    answers.partnerPortalClaim = async () => ({ data: { id: 'c1' } })
    const view = await openClaim()
    await submit(view)
    expect(calls('partnerPortalClaim')).toEqual([expect.objectContaining({ amountPaise: 123405, invoiceDate: '2026-12-31' })])
  })
  it('a login disabled while a claim is typed is signed out on submit', async () => {
    answers.partnerPortalClaim = () => refuse('unauthenticated', 'Sign in again')
    const view = await openClaim()
    await submit(view)
    expect(api.signOut).toHaveBeenCalledTimes(1)
  })
  it('only active contracts can be claimed against', () => {
    const contract = (id: string, status: string) => ({ id, title: `Contract ${id}`, from: '', to: '', amountPaise: 0, terms: '', status })
    const text = tab('claim', agency({ contracts: [contract('one', 'active'), contract('two', 'ended')] })).text()
    expect(text).toContain('Contract one')
    expect(text).not.toContain('Contract two')
  })
  it('every paise from 0.01 to 99.99, and the largest amount, converts exactly', () => {
    for (let paise = 1; paise < 10_000; paise++) expect(rupeesToPaise((paise / 100).toFixed(2))).toBe(paise)
    expect(rupeesToPaise('9999999999.99')).toBe(999_999_999_999)
    expect(['10000000000', '0.00', '1e5', '.5', '5.', '1.005'].map(rupeesToPaise)).toEqual(Array(6).fill(null))
  })
})

describe('partner portal: what a row shows', () => {
  it('a time just before and after midnight in India falls on the India day, across a month end', () => {
    const at = (submittedAt: string) => tab('registrations', cp({ registrations: [{ id: 'r', customerName: 'Test', phone: '', project: '', submittedAt, status: 'registered', protectedUntil: '2027-01-31', stage: '' }] })).text()
    expect(at('2026-12-31T18:29:59Z')).toContain('31 Dec 2026')
    expect(at('2026-12-31T18:30:00Z')).toContain('01 Jan 2027')
    expect(at('2026-12-31T18:30:00Z')).toContain('31 Jan 2027')
  })
  it('keeps the paise of a commission and marks a dispute', () => {
    const text = tab('commissions', cp({ commissions: [{ id: 'c', customerName: LONG, kind: 'accrual', status: 'accrued', amountPaise: 10000050, accruedOn: '2026-12-31', paidOn: '', disputed: true }] })).text()
    expect(text).toContain('₹1,00,000.50')
    expect(text).toContain('Disputed')
    expect(text).toContain(LONG)
  })
  it('shows a masked phone as sent, with no link, title or export that could carry another number', () => {
    const view = tab('registrations', cp({ registrations: [{ id: 'r', customerName: 'Test', phone: '90xxxxxx01', project: '', submittedAt: '', status: 'registered', protectedUntil: '', stage: '' }] }))
    expect(view.text()).toContain('90xxxxxx01')
    expect(view.find(host => host.type === 'a' || 'title' in host.props || 'href' in host.props)).toEqual([])
    expect(view.text()).not.toMatch(/export|download|csv/i)
  })
})

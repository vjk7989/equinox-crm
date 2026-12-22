import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as kit from './portalKit.testutil'

vi.mock('firebase-admin/app', () => ({ initializeApp: vi.fn() }))
vi.mock('firebase-admin/auth', async () => (await import('./portalKit.testutil')).authMock)
vi.mock('firebase-admin/firestore', async () => ({ ...(await import('./portalKit.testutil')).firestoreMock, Timestamp: {}, FieldPath: {} }))
vi.mock('firebase-admin/storage', async () => (await import('../collection.testutil')).storageMock)

// The real firebase-functions runs here, so every export says what it is and new callables are scanned without a list.
const all = await import('../index') as unknown as Record<string, { run?: kit.Fn; __endpoint?: { callableTrigger?: object } }>
const callables = Object.entries(all).filter(([, item]) => item?.__endpoint?.callableTrigger).map(([name, item]) => [name, item.run!] as const)

const PORTAL = ['partnerPortalData', 'partnerPortalRegister', 'partnerPortalClaim']
const NO_SIGN_IN = ['signInWithUsername']
const OWN_PASSWORD = ['changeOwnPassword']
const REFUSED = ['permission-denied', 'unauthenticated']
const closed = callables.filter(([name]) => ![...PORTAL, ...NO_SIGN_IN, ...OWN_PASSWORD].includes(name))

const fetchMock = vi.fn(async () => { throw new Error('no network') })
vi.stubGlobal('fetch', fetchMock)
const outcome = (run: kit.Fn, auth: unknown, data: unknown) => run({ auth, data }).then(() => 'accepted', error => String(error.code ?? error))
const snapshot = () => JSON.stringify([...kit.docs])
const login = { partnerId: 'c-aaa111', username: 'asha', name: 'Asha', active: true, sessionsAfter: 0 }
const partnerToken = { portalPartnerId: 'c-aaa111', passwordOnly: true, mustChangePassword: false, auth_time: 2_000_000_000, email: 'p-1@partner-login.sterlitee.invalid', email_verified: false, firebase: { sign_in_provider: 'custom' } }

beforeEach(() => {
  kit.start()
  fetchMock.mockClear()
  kit.docs.set('partner_logins/P1', login)
})

it('finds the callables', () => {
  expect(callables.map(([name]) => name)).toEqual(expect.arrayContaining([...PORTAL, ...NO_SIGN_IN, ...OWN_PASSWORD, 'agencyClaimBill', 'partnerLoginReset', 'adminResetPassword', 'billCreate']))
  expect(closed.length).toBeGreaterThan(50)
})

describe('a partner token at every other callable', () => {
  it.each(closed)('%s refuses it and writes nothing', async (_name, run) => {
    const stored = snapshot()
    for (const data of [undefined, {}, { id: 'x', partnerId: 'c-aaa111', uid: 'P1', email: 'adm@x.com' }]) expect(REFUSED).toContain(await outcome(run, { uid: 'P1', token: partnerToken }, data))
    expect(snapshot()).toBe(stored)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  // The claim alone must be enough, as it is in requireActor and in the rules.
  it.each(closed)('%s refuses it even with a verified admin email', async (_name, run) => {
    const stored = snapshot()
    for (const email of ['adm@x.com', 'info@sterlitee.com']) expect(REFUSED).toContain(await outcome(run, { uid: 'P1', token: { ...partnerToken, email, email_verified: true } }, {}))
    expect(snapshot()).toBe(stored)
  })
})

describe('other tokens at the partner portal', () => {
  const base = { email: 'adm@x.com', email_verified: true, auth_time: 2_000_000_000, firebase: { sign_in_provider: 'custom' } }
  const tokens: [string, object | undefined][] = [
    ['no sign-in', undefined],
    ['admin', base],
    ['owner', { ...base, email: 'info@sterlitee.com' }],
    ['desk', { ...base, email: 'desk@x.com' }],
    ['buyer', { ...base, portalCustomerId: 'C1' }],
    ['buyer and partner', { ...partnerToken, portalCustomerId: 'C1' }],
    ['empty buyer claim and partner', { ...partnerToken, portalCustomerId: '' }],
    ['Google', { ...partnerToken, firebase: { sign_in_provider: 'google.com' } }],
    ['another partner', { ...partnerToken, portalPartnerId: 'c-bbb222' }],
    ['unknown partner', { ...partnerToken, portalPartnerId: 'nobody' }],
    ...['', 0, 1, true, null, {}, ['c-aaa111'], { id: 'c-aaa111' }].map((claim): [string, object] => [`claim ${JSON.stringify(claim)}`, { ...partnerToken, portalPartnerId: claim }]),
  ]
  it.each(tokens)('%s is refused by all three and nothing is logged', async (_name, token) => {
    kit.docs.set('allowlist/desk@x.com', { role: 'gre-desk' })
    const stored = snapshot()
    for (const name of PORTAL) expect(REFUSED).toContain(await outcome(all[name].run!, token && { uid: 'P1', token }, { name: 'K', phone: '9876500001' }))
    expect(snapshot()).toBe(stored)
  })

  it('a claim without a login record is refused, and the real one is let in', async () => {
    expect(await outcome(all.partnerPortalData.run!, { uid: 'P2', token: partnerToken }, {})).toBe('unauthenticated')
    expect(await outcome(all.partnerPortalData.run!, { uid: 'P1', token: partnerToken }, {})).toBe('accepted')
  })
})

// Who may call the partner money callables. A refused call must write nothing.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from './occFirestore.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('./occFirestore.testutil')).firestoreMock)
vi.mock('../hr/pdf', () => ({ renderLetter: async () => new Uint8Array([1]) }))

const { partnerRegister } = await import('./registrations')
const { attributionCheck, attributionRequest } = await import('./attribution')
const { commissionDispute } = await import('./disputes')

type Row = Record<string, any>
const CALLS: [string, unknown, Row][] = [
  ['partnerRegister', partnerRegister, { partnerId: 'c-aaa', name: 'Ravi', phone: '9876500001' }],
  ['attributionCheck', attributionCheck, { leadId: 'L1' }],
  ['attributionRequest', attributionRequest, { leadId: 'L1', partnerId: 'c-aaa', reason: 'r' }],
  ['commissionDispute', commissionDispute, { bookingId: 'B1', reason: 'r' }],
]
const token = (email: string, extra: Row = {}) => ({ email, email_verified: true, ...extra })
const run = (fn: unknown, data: unknown, claims: Row | null) => (fn as { run: (value: object) => Promise<any> }).run({ data, ...(claims ? { auth: { uid: 'u', token: claims } } : {}) })
const settings = (doc: Row = {}) => fake.docs.set('shared_documents/crm_settings', { doc })

beforeEach(() => {
  fake.reset()
  settings()
  for (const role of ['admin', 'accounts', 'executive', 'manager', 'hr', 'gre-desk', 'cfo']) fake.docs.set(`allowlist/${role}@x.com`, { role })
  fake.docs.set('crm_partners/c-aaa', { kind: 'cp', name: 'Acme', status: 'active', listItemId: 'c-aaa' })
  fake.docs.set('crm_leads/L1', { name: 'Ravi', partner: '', phoneKey: '9000000000', firstSourceAt: '2026-01-01T00:00:00.000Z' })
  fake.docs.set('crm_commissions/C-B1', { bookingId: 'B1', kind: 'accrual', status: 'eligible' })
})

describe.each(CALLS)('%s', (_name, fn, data) => {
  const refused = async (claims: Row | null, code: string) => {
    const before = JSON.stringify([...fake.docs])
    await expect(run(fn, data, claims)).rejects.toMatchObject({ code })
    expect(JSON.stringify([...fake.docs])).toBe(before)
  }

  it('works for admin and accounts', async () => {
    await expect(run(fn, data, token('admin@x.com'))).resolves.toBeTruthy()
    await expect(run(fn, data, token('accounts@x.com'))).resolves.toBeTruthy()
  })
  it('refuses nobody and an unverified email', async () => {
    await refused(null, 'unauthenticated')
    await refused({ email: 'admin@x.com', email_verified: false }, 'unauthenticated')
  })
  it('refuses a blocked Google token, but not the password one', async () => {
    await refused(token('admin@x.com', { passwordOnly: true, firebase: { sign_in_provider: 'google.com' } }), 'permission-denied')
    await expect(run(fn, data, token('admin@x.com', { passwordOnly: true, firebase: { sign_in_provider: 'custom' } }))).resolves.toBeTruthy()
  })
  it('refuses a portal buyer, even with a staff email', () => refused(token('admin@x.com', { portalCustomerId: 'K1' }), 'permission-denied'))
  it('refuses a desk account, however it signs in', async () => {
    for (const provider of ['custom', 'google.com']) await refused(token('gre-desk@x.com', { firebase: { sign_in_provider: provider } }), 'permission-denied')
  })
  it('refuses a desk role even when an admin lists it for commission', async () => {
    settings({ permissions: { financeRoles: ['accounts', 'gre-desk'] }, finance: { roles: { commission: ['gre-desk'] } } })
    await refused(token('gre-desk@x.com', { firebase: { sign_in_provider: 'custom' } }), 'permission-denied')
  })
  it.each(['executive', 'manager', 'hr', 'stranger'])('refuses %s', who => refused(token(`${who}@x.com`), 'permission-denied'))
  it('needs both the finance role and the commission permission', async () => {
    settings({ permissions: { financeRoles: ['accounts', 'cfo'] }, finance: { roles: { commission: ['cfo'] } } })
    await refused(token('accounts@x.com'), 'permission-denied')
    await expect(run(fn, data, token('cfo@x.com'))).resolves.toBeTruthy()
    settings({ permissions: { financeRoles: ['accounts'] }, finance: { roles: { commission: ['cfo'] } } })
    await refused(token('cfo@x.com'), 'permission-denied')
  })
})

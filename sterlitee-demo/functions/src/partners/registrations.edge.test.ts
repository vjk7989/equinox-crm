// Who gets a customer: phone matching, protection boundaries, existing leads, simultaneous registrations, and what a partner is told.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from './occFirestore.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('./occFirestore.testutil')).firestoreMock)

const { forPartner, partnerRegister, registerCustomer } = await import('./registrations')
const { dayOf, enteredAt } = await import('./customerLib')

type Row = Record<string, any>
const SETTINGS = 'shared_documents/crm_settings'
const KEY = '9876500001'
const LOCK = `partner_keys/phone-${KEY}`
const NOW = new Date('2026-12-22T05:00:00.000Z')
const DAY = 86_400_000
const plus = (ms: number) => new Date(NOW.getTime() + ms)
const customer = { name: 'Ravi Kumar', phone: KEY }
const rows = (name: string) => [...fake.docs].filter(([path]) => path.startsWith(`${name}/`)).map(([, value]) => value as Row)
const partner = (id: string, patch: Row = {}) => fake.docs.set(`crm_partners/${id}`, { kind: 'cp', name: `${id} Realty`, status: 'active', archived: false, listItemId: id, version: 1, ...patch })
const lead = (id: string, patch: Row = {}) => fake.docs.set(`crm_leads/${id}`, { name: 'Held Person', phone: KEY, phoneKey: KEY, partner: '', firstSourceAt: '2026-11-02T06:00:00.000Z', ...patch })
const protection = (protectionDays: unknown) => fake.docs.set(SETTINGS, { doc: { partners: { protectionDays } } })
const register = (partnerId: string, now = NOW, raw: Row = customer) => registerCustomer(fake.db, partnerId, raw, 'acc@x.com', now)
const errorOf = async (work: Promise<unknown>) => work.then(() => null, error => error as { code: string; message: string })

beforeEach(() => {
  fake.reset()
  fake.docs.set(SETTINGS, { doc: {} })
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  partner('c-aaa')
  partner('c-bbb')
})

describe('phone matching', () => {
  it.each(['+919876500001', '+91 98765 00001', '09876500001', '98765-00001', '(+91) 98765.00001', '00919876500001', ' 9876500001 '])('reads %s as the same customer', async phone => {
    const first = await register('c-aaa')
    await expect(register('c-bbb', NOW, { name: 'Another', phone })).resolves.toMatchObject({ status: 'duplicate', leadId: first.leadId })
    expect(rows('crm_leads')).toHaveLength(1)
  })

  it.each(['', '   ', '123', '987650000', 'abcdefghij', undefined, null, {}, 9876500001])('refuses %j without writing anything', async phone => {
    const before = fake.docs.size
    await expect(register('c-aaa', NOW, { name: 'Ravi', phone })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(fake.docs.size).toBe(before)
  })

  it('takes a foreign number and matches it to itself', async () => {
    await expect(register('c-aaa', NOW, { name: 'Ann', phone: '+1 (415) 555-2671' })).resolves.toMatchObject({ status: 'registered' })
    await expect(register('c-bbb', NOW, { name: 'Ann', phone: '0014155552671' })).resolves.toMatchObject({ status: 'duplicate' })
  })

  it.each(['', '  ', undefined])('needs a customer name, not %j', async name => {
    await expect(register('c-aaa', NOW, { ...customer, name })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('leads without a matching lookup key', () => {
  it.each([['no lookup key', { phoneKey: undefined }], ['the number as alternate phone', { phone: '9000000009', phoneKey: '9000000009', altPhone: '+91 98765 00001' }]])('finds a company lead with %s', async (_label, patch) => {
    lead('L1', patch)
    await expect(register('c-aaa')).resolves.toMatchObject({ status: 'review', leadId: 'L1' })
    expect(rows('crm_leads')).toHaveLength(1)
  })
})

describe('server time', () => {
  it('ignores every time, status and owner sent by the caller', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW })
    try {
      const data = { partnerId: 'c-aaa', ...customer, at: '2000-01-01T00:00:00.000Z', now: '2000-01-01', protectedUntil: '2099-01-01', protectionDays: 3000, status: 'registered', by: 'evil@x.com', leadId: 'L-evil', created: 1 }
      const result = await (partnerRegister as any).run({ data, auth: { uid: 'a', token: { email: 'acc@x.com', email_verified: true } } })
      expect(result).toMatchObject({ registeredOn: '2026-12-22', protectedUntil: plus(60 * DAY).toISOString() })
      expect(rows('partner_registrations')).toMatchObject([{ at: NOW.toISOString(), by: 'acc@x.com', partnerId: 'c-aaa' }])
      expect(result.leadId).not.toBe('L-evil')
    } finally {
      vi.useRealTimers()
    }
  })

  it('dates a registration by the Indian day', async () => {
    expect(await register('c-aaa', new Date('2026-12-22T18:29:59.999Z'))).toMatchObject({ registeredOn: '2026-12-22' })
    expect(await register('c-aaa', new Date('2026-12-22T18:30:00.000Z'), { name: 'B', phone: '9876500002' })).toMatchObject({ registeredOn: '2026-12-23' })
    expect(await register('c-aaa', new Date('2026-12-31T18:30:00.000Z'), { name: 'C', phone: '9876500003' })).toMatchObject({ registeredOn: '2027-01-01' })
  })

  it('reads the entry date of leads in every stored form', () => {
    expect(enteredAt({ firstSourceAt: 'a', created: 'b' })).toBe('a')
    expect(enteredAt({ firstSourceAt: '', created: { toDate: () => NOW } })).toBe(NOW.toISOString())
    expect(enteredAt({})).toBe('')
    expect(dayOf('')).toBe('')
  })
})

describe('protection period', () => {
  it.each([[undefined, 60], [60, 60], [1, 1], [3650, 3650], [-1, 60], [3651, 60], [1.5, 60], ['30', 60], [null, 60]])('setting %j protects for %i days', async (setting, days) => {
    protection(setting)
    expect((await register('c-aaa')).protectedUntil).toBe(plus(days * DAY).toISOString())
  })

  it('holds until the last millisecond and not after', async () => {
    protection(1)
    await register('c-aaa')
    await expect(register('c-bbb', plus(DAY - 1))).resolves.toMatchObject({ status: 'duplicate', heldBy: 'c-aaa' })
    // Free to register, but the lead still belongs to the first partner, so staff decide.
    await expect(register('c-bbb', plus(DAY))).resolves.toMatchObject({ status: 'review', heldBy: 'c-aaa' })
    expect(rows('crm_leads')).toMatchObject([{ partner: 'c-aaa' }])
  })

  it('0 days protects nobody but still never moves the lead', async () => {
    protection(0)
    expect(await register('c-aaa')).toMatchObject({ status: 'registered', protectedUntil: '' })
    await expect(register('c-bbb', plus(1))).resolves.toMatchObject({ status: 'review' })
    expect(rows('crm_leads')).toMatchObject([{ partner: 'c-aaa' }])
  })

  it('keeps the promised end date when the setting changes later', async () => {
    await register('c-aaa')
    protection(1)
    await expect(register('c-bbb', plus(59 * DAY))).resolves.toMatchObject({ status: 'duplicate' })
  })
})

describe('two registrations of one customer', () => {
  it.each([60, 0])('exactly one of five simultaneous partners wins (%i days)', async days => {
    protection(days)
    const ids = ['c-aaa', 'c-bbb', 'c-ccc', 'c-ddd', 'c-eee']
    ids.forEach(id => partner(id))
    const results = await Promise.all(ids.map((id, index) => register(id, NOW, { name: 'Ravi', phone: ['9876500001', '+919876500001', '09876500001', '98765 00001', '98765-00001'][index] })))
    const winners = results.filter(result => result.status === 'registered')
    expect(winners).toHaveLength(1)
    expect(rows('crm_leads')).toMatchObject([{ partner: winners[0].heldBy }])
    expect(fake.docs.get(LOCK)).toMatchObject({ partnerId: winners[0].heldBy, registrationId: winners[0].registrationId })
    expect(fake.hooks.retries).toBeGreaterThan(0)
  })

  it('gives way to a company lead that arrives during the registration', async () => {
    fake.hooks.beforeCommit = () => lead('L-web')
    await expect(register('c-aaa')).resolves.toMatchObject({ status: 'review', leadId: 'L-web' })
    expect(rows('crm_leads')).toHaveLength(1)
    expect(fake.docs.has(LOCK)).toBe(false)
  })

  it('a repeat by the same partner makes no second lead and does not extend the protection', async () => {
    const first = await register('c-aaa')
    const again = await register('c-aaa', plus(10 * DAY))
    expect(again).toMatchObject({ leadId: first.leadId, heldBy: 'c-aaa', registeredOn: first.registeredOn })
    expect(rows('crm_leads')).toHaveLength(1)
    expect(fake.docs.get(LOCK)).toMatchObject({ at: NOW.toISOString(), protectedUntil: first.protectedUntil, registrationId: first.registrationId })
  })

  it('a repeat by the same partner answers as the first time', async () => {
    const first = await register('c-aaa')
    const again = await register('c-aaa', plus(1000))
    expect(forPartner(again)).toEqual(forPartner(first))
    expect(rows('partner_registrations')).toHaveLength(1)
  })

  it('the same partner twice at the same moment makes one lead', async () => {
    const results = await Promise.all([register('c-aaa'), register('c-aaa')])
    expect(new Set(results.map(result => result.leadId)).size).toBe(1)
    expect(rows('crm_leads')).toHaveLength(1)
  })
})

describe('a customer already in the CRM', () => {
  it.each([['company', ''], ['another partner', 'c-bbb'], ['an unknown partner', 'Someone Else']])('a lead of %s is left alone and goes to review', async (_label, owner) => {
    lead('L1', { partner: owner })
    const before = structuredClone(fake.docs.get('crm_leads/L1'))
    await expect(register('c-aaa')).resolves.toMatchObject({ status: 'review', leadId: 'L1', heldBy: owner, protectedUntil: '', registeredOn: '2026-11-02' })
    expect(fake.docs.get('crm_leads/L1')).toEqual(before)
    expect(rows('crm_leads')).toHaveLength(1)
    expect(fake.docs.has(LOCK)).toBe(false)
  })

  it('a lost company lead is still the company\'s', async () => {
    lead('L1', { status: 'Lost' })
    await expect(register('c-aaa')).resolves.toMatchObject({ status: 'review', leadId: 'L1' })
  })

  it.each([['c-aaa'], ['C-AAA Realty'], [' c-aaa realty ']])('the partner\'s own lead, stored as %j, gets protection and no copy', async value => {
    lead('L1', { partner: value })
    await expect(register('c-aaa')).resolves.toMatchObject({ status: 'registered', leadId: 'L1' })
    expect(rows('crm_leads')).toHaveLength(1)
  })

  it('uses the live lead when an archived one has the same phone', async () => {
    lead('L-old', { archived: true, partner: 'c-aaa', firstSourceAt: '2025-01-01T00:00:00.000Z' })
    lead('L-live')
    await expect(register('c-aaa')).resolves.toMatchObject({ status: 'review', leadId: 'L-live' })
  })

  it('makes a new lead when only an archived one exists', async () => {
    lead('L-old', { archived: true })
    const result = await register('c-aaa')
    expect(result.status).toBe('registered')
    expect(result.leadId).not.toBe('L-old')
    expect(fake.docs.get('crm_leads/L-old')).toMatchObject({ archived: true, partner: '' })
  })

  it('takes the earliest of several live leads', async () => {
    lead('L-late', { partner: 'c-aaa', firstSourceAt: '2026-12-01T00:00:00.000Z' })
    lead('L-early')
    await expect(register('c-aaa')).resolves.toMatchObject({ status: 'review', leadId: 'L-early' })
  })

  it('follows a merged lead to the lead that was kept, even when that one has another phone', async () => {
    lead('L-merged', { archived: true, mergedInto: 'L-kept' })
    lead('L-kept', { phone: '9000000009', phoneKey: '9000000009' })
    await expect(register('c-aaa')).resolves.toMatchObject({ status: 'review', leadId: 'L-kept' })
    expect(rows('crm_leads')).toHaveLength(2)
  })
})

describe('who may register', () => {
  it.each([['pending', { status: 'pending' }], ['rejected', { status: 'rejected' }], ['archived', { archived: true }], ['agency', { kind: 'agency' }]])('refuses a(n) %s partner and writes nothing', async (_label, patch) => {
    partner('c-new', patch)
    const before = fake.docs.size
    await expect(register('c-new')).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(fake.docs.size).toBe(before)
  })

  it('refuses an unknown partner', async () => {
    await expect(register('c-none')).rejects.toMatchObject({ code: 'not-found' })
  })

  it('refuses a partner archived during the registration', async () => {
    fake.hooks.beforeCommit = () => partner('c-aaa', { archived: true })
    await expect(register('c-aaa')).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(rows('crm_leads')).toHaveLength(0)
  })
})

describe('what a partner is told', () => {
  const SECRETS = /c-bbb|L-secret|Held Person|company|review|duplicate/i

  it('a customer held by anyone gives status and date only', async () => {
    for (const owner of ['', 'c-bbb']) {
      lead('L-secret', { partner: owner })
      expect(forPartner(await register('c-aaa'))).toEqual({ status: 'already-registered', registeredOn: '2026-11-02' })
    }
    fake.docs.delete('crm_leads/L-secret')
    await register('c-bbb')
    expect(forPartner(await register('c-aaa', plus(DAY)))).toEqual({ status: 'already-registered', registeredOn: '2026-12-22' })
  })

  it('a successful registration names no lead or holder', async () => {
    expect(Object.keys(forPartner(await register('c-aaa'))).sort()).toEqual(['protectedUntil', 'registeredOn', 'registrationId', 'status'])
  })

  it('errors say nothing about the holder', async () => {
    lead('L-secret', { partner: 'c-bbb' })
    partner('c-new', { status: 'pending' })
    const errors = [await errorOf(register('c-new')), await errorOf(register('c-none')), await errorOf(register('c-aaa', NOW, { ...customer, name: '' })), await errorOf(register('c-aaa', NOW, { ...customer, email: 'x'.repeat(500) }))]
    for (const error of errors) if (error) expect(error.message).not.toMatch(SECRETS)
    expect(errors.slice(0, 3).every(Boolean)).toBe(true)
  })
})

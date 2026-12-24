import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from './collection.testutil'

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('./collection.testutil')).firestoreMock)
vi.mock('firebase-admin/storage', async () => (await import('./collection.testutil')).storageMock)
vi.mock('./hr/pdf', () => ({ renderLetter: async () => new Uint8Array([1, 2, 3]) }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: unknown) => handler }))
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const { certifyMilestone, runDemandDaily } = await import('./demands')
type Fn = (r: unknown) => Promise<any>
const as = (email: string, data: unknown) => ({ auth: { token: { email, email_verified: true } }, data })
const at = (day: string) => Date.parse(`${day}T05:00:00Z`)
const demands = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('crm_demands/'))
const mails = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('mail_outbox/')).map(([, data]) => data)

beforeEach(() => {
  fake.reset()
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('crm_bookings/B1', { execEmail: 'exe@x.com', number: 'B-1', customerId: 'C1', unitId: 'U1', status: 'confirmed' })
  fake.docs.set('crm_customers/C1', { applicants: [{ name: 'Ravi', email: 'r@x.com' }] })
  fake.docs.set('crm_units/U1', { project: 'Regal Park', unitNo: '12' })
  const base = { bookingId: 'B1', customerId: 'C1', projectId: 'regal', amount: 100000, paid: 0, status: 'Due' }
  fake.docs.set('crm_payments/P1', { ...base, milestone: 'Booking', due: '2026-12-25' })
  fake.docs.set('crm_payments/P2', { ...base, milestone: 'Slab', due: '2026-12-25', rowKey: 'slab', needsCertification: true })
  fake.docs.set('crm_payments/P3', { ...base, milestone: 'Later', due: '2027-03-01' })
})

describe('certifyMilestone', () => {
  const certify = (email: string, data: unknown) => (certifyMilestone as unknown as Fn)(as(email, data))
  it('is role-checked and idempotent', async () => {
    await expect(certify('acc@x.com', { projectId: 'regal', rowKey: 'slab' })).rejects.toThrow('Not permitted')
    expect(await certify('adm@x.com', { projectId: 'regal', rowKey: 'slab' })).toEqual({ id: 'regal_slab', already: false })
    expect(await certify('adm@x.com', { projectId: 'regal', rowKey: 'slab' })).toEqual({ id: 'regal_slab', already: true })
    expect(fake.docs.get('milestone_certs/regal_slab')).toMatchObject({ certifiedBy: 'adm@x.com' })
  })
  it('the certify role list is admin-editable', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { bookings: { roles: { certify: ['accounts'] } } } })
    await expect(certify('acc@x.com', { projectId: 'regal', rowKey: 'slab' })).resolves.toMatchObject({ already: false })
  })
})

describe('demandDaily', () => {
  it.each<[string, Record<string, unknown> | null]>([['is gone', null], ['has no readable amount', { amount: 'lots' }], ['has no readable paid figure', { paid: 'some' }]])('keeps a demand open and adds nothing for its booking when a listed payment %s', async (_, over) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    await runDemandDaily(fake.db, at('2026-12-20'))
    const [path] = demands()[0]
    if (over) fake.docs.set('crm_payments/P1', { ...fake.docs.get('crm_payments/P1'), ...over })
    else fake.docs.delete('crm_payments/P1')
    fake.docs.set('milestone_certs/regal_slab', {})
    expect(await runDemandDaily(fake.db, at('2026-12-22'))).toEqual({ demands: 0, reminders: 0 })
    expect(demands().map(([, demand]) => demand.status)).toEqual(['open'])
    expect(logged).toHaveBeenCalledWith('damaged demand', path.split('/')[1])
    // A cancelled booking still closes it.
    fake.docs.set('crm_bookings/B1', { ...fake.docs.get('crm_bookings/B1'), status: 'cancelled' })
    await runDemandDaily(fake.db, at('2026-12-23'))
    expect(demands()[0][1].status).toBe('cancelled')
    logged.mockRestore()
  })
  it.each([[{ paid: 'some' }], [{ paidPaise: {} }]])('asks nothing for a payment whose paid figure is damaged: %j', async over => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    fake.docs.set('crm_payments/P1', { ...fake.docs.get('crm_payments/P1'), ...over })
    expect(await runDemandDaily(fake.db, at('2026-12-20'))).toEqual({ demands: 0, reminders: 0 })
    expect(logged.mock.calls).toEqual([['damaged payment skipped', 'P1']])
    logged.mockRestore()
  })
  it('makes nothing new for a booking whose open demand lost its payment list, and leaves that demand open', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    fake.docs.set('crm_bookings/B2', { ...fake.docs.get('crm_bookings/B1') })
    fake.docs.set('crm_payments/Q1', { ...fake.docs.get('crm_payments/P1'), bookingId: 'B2' })
    for (const [id, paymentIds] of [['none', undefined], ['text', 'P1']]) fake.docs.set(`crm_demands/${id}`, { bookingId: 'B1', customerId: 'C1', status: 'open', amountPaise: 1, dueOn: '2026-12-25', ...(paymentIds ? { paymentIds } : {}) })
    expect(await runDemandDaily(fake.db, at('2026-12-20'))).toMatchObject({ demands: 1 })
    expect(await runDemandDaily(fake.db, at('2026-12-21'))).toMatchObject({ demands: 0 })
    expect(demands().filter(([, demand]) => demand.bookingId === 'B1').map(([, demand]) => demand.status)).toEqual(['open', 'open'])
    expect(logged).toHaveBeenCalledWith('damaged demand', 'text')
    logged.mockRestore()
  })
  it('skips a damaged payment and still demands the rest, once', async () => {
    const real = fake.db.doc
    // As Firestore: an odd number of path parts is refused.
    const doc = vi.spyOn(fake.db, 'doc').mockImplementation(path => { if (path.split('/').length % 2) throw new Error('not a document path'); return real(path) })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    fake.docs.set('crm_payments/BAD', { ...fake.docs.get('crm_payments/P1'), bookingId: 'x/y' })
    expect(await runDemandDaily(fake.db, at('2026-12-20'))).toEqual({ demands: 1, reminders: 1 })
    expect(await runDemandDaily(fake.db, at('2026-12-20'))).toEqual({ demands: 0, reminders: 0 })
    expect(demands().map(([, demand]) => demand.paymentIds)).toEqual([['P1']])
    expect(logged).toHaveBeenCalledWith('demand row skipped', 'BAD', 'Error')
    doc.mockRestore(); logged.mockRestore()
  })
  it('demands only certified rows inside the window, numbered, with a letter', async () => {
    expect(await runDemandDaily(fake.db, at('2026-12-20'))).toMatchObject({ demands: 1 })
    expect(demands()).toHaveLength(1)
    const [, demand] = demands()[0]
    expect(demand).toMatchObject({ bookingId: 'B1', paymentIds: ['P1'], amountPaise: 10000000, dueOn: '2026-12-25', status: 'open' })
    expect(demand.number).toMatch(/0001$/)
    expect(demand.execEmail).toBe('exe@x.com')
    expect(demand.pdfPath).toMatch(/^crm-documents\/B1\/demand-/)
    expect(fake.saved).toHaveLength(1)
    // Running again creates nothing new.
    expect(await runDemandDaily(fake.db, at('2026-12-20'))).toMatchObject({ demands: 0 })
  })
  it('demands the uncertified row once it is certified', async () => {
    await runDemandDaily(fake.db, at('2026-12-20'))
    fake.docs.set('milestone_certs/regal_slab', { projectId: 'regal', rowKey: 'slab' })
    expect(await runDemandDaily(fake.db, at('2026-12-21'))).toMatchObject({ demands: 1 })
    expect(demands().map(([, d]) => d.paymentIds)).toEqual([['P1'], ['P2']])
    expect(demands()[1][1].number).toMatch(/0002$/)
  })
  it('sends one reminder per offset with the PDF, and none once paid', async () => {
    const first = await runDemandDaily(fake.db, at('2026-12-20'))
    expect(first.reminders).toBe(1)
    expect(mails()).toHaveLength(1)
    expect(mails()[0]).toMatchObject({ customerId: 'C1', to: 'r@x.com', category: 'utility', status: 'queued', attachment: { path: expect.stringMatching(/^crm-documents\/B1\/demand-/) } })
    expect((await runDemandDaily(fake.db, at('2026-12-20'))).reminders).toBe(0)
    expect((await runDemandDaily(fake.db, at('2026-12-22'))).reminders).toBe(1)
    expect(mails()).toHaveLength(2)
    expect(demands()[0][1].reminders).toHaveLength(2)
    fake.docs.set('crm_payments/P1', { ...fake.docs.get('crm_payments/P1'), paidPaise: 10000000, paid: 100000, status: 'Paid' })
    expect((await runDemandDaily(fake.db, at('2026-12-24'))).reminders).toBe(0)
    expect(mails()).toHaveLength(2)
    expect(demands()[0][1].status).toBe('paid')
  })
  it('the reminder quotes the balance outstanding at send time', async () => {
    fake.docs.set('crm_payments/P1', { ...fake.docs.get('crm_payments/P1'), paidPaise: 4000000, paid: 40000 })
    await runDemandDaily(fake.db, at('2026-12-20'))
    expect(mails()[0].body).toContain('60,000')
    expect(mails()[0].body).not.toContain('1,00,000')
  })
  it('after an outage only the latest due reminder goes out, earlier ones are marked', async () => {
    await runDemandDaily(fake.db, at('2026-12-18'))
    expect(mails()).toHaveLength(1)
    // Next run is after the due date: b3, b1, due-day and a1 fell due meanwhile.
    expect((await runDemandDaily(fake.db, at('2026-12-26'))).reminders).toBe(1)
    expect(mails()).toHaveLength(2)
    expect(demands()[0][1].reminders).toHaveLength(4)
  })
})

describe('a cancelled or archived booking owes nothing', () => {
  const booking = (over: Record<string, unknown>) => fake.docs.set('crm_bookings/B1', { ...fake.docs.get('crm_bookings/B1'), ...over })
  for (const [name, over] of [['cancelled', { status: 'cancelled' }], ['archived', { archived: true }]] as const) {
    it(`${name}: no new demand and no reminder, payment rows untouched`, async () => {
      booking(over)
      expect(await runDemandDaily(fake.db, at('2026-12-20'))).toEqual({ demands: 0, reminders: 0 })
      expect(demands()).toHaveLength(0)
      expect(mails()).toHaveLength(0)
      expect(fake.docs.get('crm_payments/P1')).toMatchObject({ status: 'Due', amount: 100000, paid: 0 })
    })
    it(`${name}: the open demand is closed with a reason and reminds no more`, async () => {
      await runDemandDaily(fake.db, at('2026-12-20'))
      booking(over)
      expect(await runDemandDaily(fake.db, at('2026-12-22'))).toEqual({ demands: 0, reminders: 0 })
      expect(mails()).toHaveLength(1)
      expect(demands()[0][1]).toMatchObject({ status: 'cancelled', closedReason: 'Booking cancelled', closedAt: at('2026-12-22') })
    })
  }
  it('a restored booking is demanded again', async () => {
    await runDemandDaily(fake.db, at('2026-12-20'))
    booking({ status: 'cancelled', archived: true })
    await runDemandDaily(fake.db, at('2026-12-21'))
    booking({ status: 'confirmed', archived: false })
    expect(await runDemandDaily(fake.db, at('2026-12-22'))).toMatchObject({ demands: 1 })
    expect(demands().map(([, demand]) => demand.status)).toEqual(['cancelled', 'open'])
  })
})

import { beforeEach, describe, expect, it, vi } from 'vitest'

// B5: moving a deal into a countsAsBooking stage creates {dealId}-m{n} payments, create-only.
const fake = vi.hoisted(() => {
  type Data = Record<string, unknown>
  const docs = new Map<string, Data>()
  const creates: string[] = []
  const ref = (path: string) => ({
    path,
    get: async () => ({ exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) }),
    create: async (data: Data) => {
      if (docs.has(path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 })
      docs.set(path, structuredClone(data)); if (path.startsWith('crm_payments/')) creates.push(path)
    },
  })
  return { docs, creates, db: { doc: ref, collection: (name: string) => ({ doc: (id: string) => ref(`${name}/${id}`) }), runTransaction: async (run: (tx: unknown) => Promise<void>) => run({ get: (r: { get: () => unknown }) => r.get(), set: (r: { path: string }, data: Data) => docs.set(r.path, structuredClone(data)), create: (r: { path: string }, data: Data) => docs.set(r.path, structuredClone(data)) }) }, handler: null as null | ((event: unknown) => Promise<void>) }
})

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts' } }))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (_path: string, handler: (event: unknown) => Promise<void>) => { fake.handler = handler; return handler } }))

await import('./dealTriggers')
const { DEFAULT_SCHEDULE, planPayments, sanitizeSchedule } = await import('./crm/paymentLib')

const fire = (before: unknown, after: unknown, dealId = 'D1', time = '2026-12-18T10:00:00.000Z') =>
  fake.handler!({ time, params: { dealId }, data: { before: { data: () => before ?? undefined }, after: { data: () => after ?? undefined } } })
const payments = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('crm_payments/')).map(([path, data]) => ({ id: path.split('/')[1], ...data })) as Array<{ id: string; amount: number; due: string }>
const deal = (stage: string, value: unknown = 10_000_000) => ({ stage, value, unit: 'Villa 51', customer: 'Asha', execEmail: 'ravi@x.com' })
const sum = (rows: Array<{ amount: unknown }>) => rows.reduce((total, row) => total + (row.amount as number), 0)

beforeEach(() => {
  fake.docs.clear()
  fake.creates.length = 0
})

describe('B5 trigger', () => {
  it('Negotiation -> Token Paid creates D1-m1..mN with the default schedule', async () => {
    await fire(deal('Negotiation'), deal('Token Paid'))
    expect(payments().map(row => row.id)).toEqual(DEFAULT_SCHEDULE.construction.map((_, index) => `D1-m${index + 1}`))
    expect(sum(payments())).toBe(10_000_000)
  })

  it('a deal created directly in a booking stage creates payments', async () => {
    await fire(null, deal('Agreement'))
    expect(payments().length).toBe(DEFAULT_SCHEDULE.construction.length)
  })

  it('booking -> another booking stage creates nothing', async () => {
    await fire(deal('Token Paid'), deal('Agreement'))
    expect(fake.creates).toEqual([])
  })

  it('non-booking -> non-booking creates nothing; deleted deal creates nothing', async () => {
    await fire(deal('Enquiry'), deal('Negotiation'))
    await fire(deal('Token Paid'), null)
    expect(fake.creates).toEqual([])
  })

  it('replay is create-only: an existing payment (e.g. edited as paid) is not overwritten and no error is thrown', async () => {
    await fire(deal('Negotiation'), deal('Token Paid'))
    fake.docs.set('crm_payments/D1-m1', { ...fake.docs.get('crm_payments/D1-m1'), paid: 1500000, status: 'Paid' })
    fake.creates.length = 0
    await expect(fire(deal('Negotiation'), deal('Token Paid'))).resolves.toBeUndefined()
    expect(fake.creates).toEqual([])
    expect(fake.docs.get('crm_payments/D1-m1')).toMatchObject({ paid: 1500000, status: 'Paid' })
  })

  it('back out of booking and in again: no duplicate payments', async () => {
    await fire(deal('Negotiation'), deal('Token Paid'))
    await fire(deal('Token Paid'), deal('Negotiation'))
    await fire(deal('Negotiation'), deal('Token Paid'))
    expect(payments().length).toBe(DEFAULT_SCHEDULE.construction.length)
  })

  it('a custom countsAsBooking stage from crm_settings is honoured', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { lists: { dealStages: [{ id: 'Negotiation', label: 'Negotiation', countsAsBooking: true }] } } })
    await fire(deal('Enquiry'), deal('Negotiation'))
    expect(payments().length).toBeGreaterThan(0)
  })

  it('a valid custom schedule in rates is used', async () => {
    fake.docs.set('shared_documents/rates', { doc: { rates: { schedule: { atsLandPercent: 25, construction: [
      { particulars: 'A', percent: 40, timeline: '10 Days from Booking', prePossessionPercent: 50 },
      { particulars: 'B', percent: 60, timeline: 'Later', prePossessionPercent: 50 },
    ] } } } })
    await fire(deal('Negotiation'), deal('Token Paid', 1_000_001))
    expect(payments().map(row => [row.id, row.amount, row.due])).toEqual([['D1-m1', 400000, '2026-12-28'], ['D1-m2', 600001, '']])
  })

  it('a missing or invalid schedule falls back to the default', async () => {
    fake.docs.set('shared_documents/rates', { doc: { rates: { schedule: { atsLandPercent: 25, construction: [{ particulars: 'only one', percent: 100, prePossessionPercent: 100 }] } } } })
    await fire(deal('Negotiation'), deal('Token Paid'))
    expect(payments().length).toBe(DEFAULT_SCHEDULE.construction.length)
  })

  it.each([0, -5, NaN, '1000000', null])('deal value %s creates no payments', async value => {
    await fire(deal('Negotiation'), deal('Token Paid', value))
    expect(fake.creates).toEqual([])
  })
})

describe('B5 amounts add up exactly', () => {
  it.each([1, 7, 99, 12_345_679, 99_999_999, 123_456_789_01])('value %s', value => {
    const rows = planPayments({ id: 'D', value }, null, '2026-12-18')
    expect(sum(rows.map(row => row.data))).toBe(value)
  })

  it('no payment is ever negative, even when the leading rows already use 100% and rounding goes up', () => {
    const schedule = sanitizeSchedule({ atsLandPercent: 25, construction: [
      { particulars: 'A', percent: 50, timeline: '', prePossessionPercent: 50 },
      { particulars: 'B', percent: 50, timeline: '', prePossessionPercent: 50 },
      { particulars: 'C', percent: 0, timeline: '', prePossessionPercent: 0 },
    ] })
    expect(schedule).not.toBeNull()
    const rows = planPayments({ id: 'D', value: 12_345_675 }, schedule, '2026-12-18')
    expect(sum(rows.map(row => row.data))).toBe(12_345_675)
    expect(rows.filter(row => (row.data.amount as number) < 0)).toEqual([])
  })

  it('a fractional deal value: amounts still add up to the stored deal value', () => {
    const rows = planPayments({ id: 'D', value: 1000.6 }, null, '2026-12-18')
    expect(sum(rows.map(row => row.data))).toBe(Math.round(1000.6))
  })

  it('every amount is a whole rupee', () => {
    const rows = planPayments({ id: 'D', value: 12_345_679 }, null, '2026-12-18')
    expect(rows.every(row => Number.isInteger(row.data.amount))).toBe(true)
  })
})

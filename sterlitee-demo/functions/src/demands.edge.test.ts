// The daily run with damaged records in it: each is logged by id and skipped, everyone else is served once, and an outage still fails.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from './collection.testutil'

const renderLetter = vi.hoisted(() => vi.fn())
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('./collection.testutil')).firestoreMock)
vi.mock('firebase-admin/storage', async () => (await import('./collection.testutil')).storageMock)
vi.mock('./hr/pdf', () => ({ renderLetter }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: unknown) => handler }))
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})
const { runDemandDaily } = await import('./demands')

const run = (day: string) => runDemandDaily(fake.db, Date.parse(`${day}T05:00:00Z`))
const under = (name: string) => [...fake.docs.entries()].filter(([path]) => path.startsWith(`${name}/`)).map(([path, row]) => ({ id: path.split('/')[1], ...row }) as Record<string, any>)
const demandsOf = (bookingId: string) => under('crm_demands').filter(demand => demand.bookingId === bookingId)
const mailsOf = (customerId: string) => under('mail_outbox').filter(mail => mail.customerId === customerId)
const change = (path: string, over: object) => fake.docs.set(path, { ...fake.docs.get(path), ...over })
const unavailable = () => Object.assign(new Error('Service unavailable while reading Ravi Kumar r@x.com 9876543210'), { code: 14 })
const PERSONAL = /Ravi|r@x\.com|9876543210/
const openDemand = (over: object = {}) => ({ bookingId: 'B1', customerId: 'C1', projectId: 'regal', number: 'D-1', paymentIds: ['P1'], amountPaise: 10000000, dueOn: '2026-12-25', reminders: [], pdfPath: 'old.pdf', status: 'open', createdAt: 1, archived: false, ...over })

const realDoc = fake.db.doc
const realCollection = fake.db.collection
const realTransaction = fake.db.runTransaction
let logged: ReturnType<typeof vi.spyOn>
const log = () => logged.mock.calls.map((args: unknown[]) => args.map(arg => (arg instanceof Error ? `${arg.message} ${arg.stack}` : String(arg))).join(' ')).join('\n')

beforeEach(() => {
  fake.reset()
  renderLetter.mockReset().mockResolvedValue(new Uint8Array([1, 2, 3]))
  logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  // As Firestore: an empty part, or an odd number of parts, is not a document path.
  fake.db.doc = (path: string) => { const parts = path.split('/'); if (parts.length % 2 || parts.some(part => !part)) throw new Error(`not a document path: ${path}`); return realDoc(path) }
  for (const [n, name, email] of [['1', 'Ravi Kumar', 'r@x.com'], ['2', 'Healthy', 'h@x.com']]) {
    fake.docs.set(`crm_bookings/B${n}`, { number: `B-${n}`, customerId: `C${n}`, unitId: 'U1', status: 'confirmed' })
    fake.docs.set(`crm_customers/C${n}`, { applicants: [{ name, email, phone: '9876543210' }] })
    fake.docs.set(`crm_payments/P${n}`, { bookingId: `B${n}`, customerId: `C${n}`, customer: name, projectId: 'regal', milestone: 'Booking', due: '2026-12-25', amount: 100000, paid: 0, status: 'Due' })
  }
  fake.docs.set('crm_units/U1', { project: 'Regal Park', unitNo: '12' })
})
afterEach(() => {
  logged.mockRestore()
  Object.assign(fake.db, { doc: realDoc, collection: realCollection, runTransaction: realTransaction })
})

const PAYMENTS: [string, object][] = [
  ['bookingId a number', { bookingId: 5 }], ['bookingId an object', { bookingId: { id: 'B1' } }],
  ['amount in words', { amount: '1,00,000' }], ['amount an object', { amount: { value: 1 } }],
  ['due in words', { due: '10 Dec 2026' }], ['due a number', { due: 0 }], ['due a timestamp', { due: { seconds: 1 } }],
]
describe('a damaged payment', () => {
  it.each(PAYMENTS)('%s: asks nothing of that customer, and the other is served once', async (_, over) => {
    change('crm_payments/P1', over)
    expect(await run('2026-12-20')).toEqual({ demands: 1, reminders: 1 })
    expect(await run('2026-12-20')).toEqual({ demands: 0, reminders: 0 })
    expect(under('crm_demands').map(demand => demand.paymentIds)).toEqual([['P2']])
    expect(mailsOf('C2')).toHaveLength(1)
  })
  it.each(PAYMENTS)('%s: is logged by its id, without personal data', async (_, over) => {
    change('crm_payments/P1', over)
    await run('2026-12-20').catch(() => {})
    expect(log()).toMatch(/\bP1\b/)
    expect(log()).not.toMatch(PERSONAL)
  })
  it('that is the only one still owed does not fail the run day after day', async () => {
    change('crm_payments/P1', { bookingId: 'x/y' })
    expect(await run('2026-12-20')).toEqual({ demands: 1, reminders: 1 })
    change('crm_payments/P2', { status: 'Paid', paid: 100000 })
    await expect(run('2026-12-21')).resolves.toEqual({ demands: 0, reminders: 0 })
  })
})

describe('a damaged booking or customer', () => {
  it.each<[string, string, object]>([
    ['booking unit an object', 'crm_bookings/B1', { unitId: {} }], ['booking executive a list', 'crm_bookings/B1', { execEmail: [null] }], ['booking status a number', 'crm_bookings/B1', { status: 5, archived: 'no' }],
    ['applicants text', 'crm_customers/C1', { applicants: 'Ravi Kumar' }], ['applicants an object', 'crm_customers/C1', { applicants: { name: 'Ravi Kumar' } }], ['an empty applicant', 'crm_customers/C1', { applicants: [null] }],
  ])('%s: the other customer is served, nothing is asked twice, no personal data is logged', async (_, path, over) => {
    change(path, over)
    await run('2026-12-20')
    await run('2026-12-20')
    expect([demandsOf('B1').length, demandsOf('B2').length, mailsOf('C2').length]).toEqual([1, 1, 1])
    expect(mailsOf('C1').length).toBeLessThanOrEqual(1)
    expect(log()).not.toMatch(PERSONAL)
  })
  it('a letter that cannot be drawn is logged without the words it stopped at', async () => {
    renderLetter.mockRejectedValueOnce(new Error('WinAnsi cannot encode "र" in Ravi Kumar, r@x.com'))
    expect((await run('2026-12-20')).demands).toBe(2)
    expect(log()).toContain('demand letter failed')
    expect(log()).not.toMatch(PERSONAL)
  })
})

const DEMANDS: [string, object][] = [
  ['amount in words', { amountPaise: 'one lakh' }], ['amount null', { amountPaise: null }], ['amount an object', { amountPaise: {} }],
  ['an empty payment list', { paymentIds: [] }], ['a payment list of null', { paymentIds: [null] }], ['a payment list of objects', { paymentIds: [{ id: 'P1' }] }],
  ['due date null', { dueOn: null }], ['due date an object', { dueOn: {} }], ['reminders a number', { reminders: 5 }], ['reminders an object', { reminders: {} }],
]
describe('a damaged open demand', () => {
  it.each(DEMANDS)('%s: stays open, is logged by id, is not repeated, and the other customer is served', async (_, over) => {
    fake.docs.set('crm_demands/D1', openDemand(over))
    await run('2026-12-20')
    await run('2026-12-21')
    expect(demandsOf('B1').map(({ id, status }) => [id, status])).toEqual([['D1', 'open']])
    expect([demandsOf('B2').length, mailsOf('C2').length]).toEqual([1, 1])
    expect(log()).toMatch(/\bD1\b/)
    expect(log()).not.toMatch(PERSONAL)
  })
  it.each([['null', null], ['a number', 5], ['a map', { 0: 'P1' }]])('payment list %s: untouched even when its rows are paid and its booking is cancelled', async (_, paymentIds) => {
    fake.docs.set('crm_demands/D1', openDemand({ paymentIds }))
    const before = structuredClone(fake.docs.get('crm_demands/D1'))
    await run('2026-12-20')
    change('crm_payments/P1', { status: 'Paid', paid: 100000 })
    await run('2026-12-21')
    change('crm_bookings/B1', { status: 'cancelled' })
    await run('2026-12-22')
    expect(fake.docs.get('crm_demands/D1')).toEqual(before)
    expect([demandsOf('B1').length, demandsOf('B2').length, mailsOf('C1').length]).toEqual([1, 1, 0])
  })
})

describe('a run that breaks halfway', () => {
  it('counts only the demand it made; the next run makes the other one, once', async () => {
    let calls = 0
    fake.db.runTransaction = (work: never) => (++calls === 1 ? Promise.reject(new Error('numbering of Ravi Kumar is damaged')) : realTransaction(work))
    expect(await run('2026-12-20')).toEqual({ demands: 1, reminders: 1 })
    expect(log()).toMatch(/\bP1\b/)
    expect(log()).not.toMatch(PERSONAL)
    expect(await run('2026-12-20')).toEqual({ demands: 1, reminders: 1 })
    expect([demandsOf('B1').length, demandsOf('B2').length]).toEqual([1, 1])
  })
  it('after queueing a mail but before noting it: the mail is not sent twice', async () => {
    fake.docs.set('crm_demands/D1', openDemand())
    const doc = fake.db.doc
    fake.db.doc = (path: string) => (path === 'crm_demands/D1' ? { ...doc(path), update: async () => { throw new Error('crashed') } } : doc(path))
    await run('2026-12-20')
    fake.db.doc = doc
    expect((await run('2026-12-20')).reminders).toBe(0)
    expect(mailsOf('C1')).toHaveLength(1)
    expect(demandsOf('B1')[0].reminders).toEqual(['D1:b7'])
  })
})

describe('a database-wide failure', () => {
  it('while making demands: reminders still go, and the run ends as failed', async () => {
    fake.docs.set('crm_demands/D1', openDemand())
    fake.db.collection = (name: string) => (name === 'crm_payments' ? { where: () => ({ get: async () => { throw unavailable() } }) } : realCollection(name))
    await expect(run('2026-12-20')).rejects.toMatchObject({ code: 14 })
    expect(mailsOf('C1')).toHaveLength(1)
  })
  it('while reminding is not hidden by one demand without a payment list', async () => {
    fake.docs.set('crm_demands/D1', openDemand())
    fake.docs.set('crm_demands/D2', openDemand({ bookingId: 'B2', customerId: 'C2', paymentIds: null }))
    const doc = fake.db.doc
    fake.db.doc = (path: string) => (path.startsWith('crm_payments/') ? { ...doc(path), get: async () => { throw unavailable() } } : doc(path))
    await expect(run('2026-12-20')).rejects.toMatchObject({ code: 14 })
  })
  it('that starts after the first demand is made is not hidden', async () => {
    let calls = 0
    fake.db.runTransaction = (work: never) => (++calls > 1 ? Promise.reject(unavailable()) : realTransaction(work))
    await expect(run('2026-12-20')).rejects.toMatchObject({ code: 14 })
  })
})

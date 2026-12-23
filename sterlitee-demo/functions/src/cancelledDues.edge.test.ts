// Cancelled bookings and booking charges at the edges: part-paid rows, two bookings of one buyer, a cancellation while the
// jobs run, rows from before the new fields, owner changes, and how much the daily jobs read.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from './collection.testutil'

const during = vi.hoisted(() => ({ letter: () => undefined as void }))
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('./collection.testutil')).firestoreMock)
vi.mock('firebase-admin/storage', async () => (await import('./collection.testutil')).storageMock)
vi.mock('./hr/pdf', () => ({ renderLetter: async () => { during.letter(); return new Uint8Array([1, 2, 3]) } }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: unknown) => handler }))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentUpdated: (_: unknown, handler: unknown) => handler, onDocumentWritten: (_: unknown, handler: unknown) => handler, onDocumentCreated: (_: unknown, handler: unknown) => handler }))
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const { runDemandDaily } = await import('./demands')
const { runCollectionAlerts } = await import('./collectionAlerts')
const { addCharge } = await import('./charges')
const { restampExec } = await import('./execRestamp')
const { processMail } = await import('./mailSend')
const { pdfRupees } = await import('./crm/moneyLib')

type Row = Record<string, any>
// The shared fake reads any operator but 'in' as '=='; the alerts job asks for status != Paid.
const collection = fake.db.collection
fake.db.collection = (name: string) => ({ ...collection(name), where: (field: string, op: string, value: unknown) => op !== '!=' ? collection(name).where(field, op, value)
  : { get: async () => ({ docs: (await collection(name).get()).docs.filter((doc: any) => doc.data()[field] !== undefined && doc.data()[field] !== value) }) } })
const at = (day: string) => Date.parse(`${day}T05:00:00Z`)
const morning = (day: string) => new Date(at(day))
const under = (name: string) => [...fake.docs.entries()].filter(([path]) => path.startsWith(`${name}/`)).map(([path, data]) => ({ ...data, id: path.split('/')[1] }) as Row)
const set = (path: string, data: Row) => void fake.docs.set(path, data)
const patch = (path: string, data: Row) => set(path, { ...fake.docs.get(path), ...data })
const cancel = (id: string) => patch(`crm_bookings/${id}`, { status: 'cancelled', archived: true })
const charge = (email: string, data: Row) => (addCharge as unknown as (r: unknown) => Promise<Row>)({ auth: { token: { email, email_verified: true } }, data })
const booking = { execEmail: 'exe@x.com', customerId: 'C1', projectId: 'regal', status: 'confirmed', archived: false }
const row = { bookingId: 'B1', customerId: 'C1', projectId: 'regal', customer: 'Ravi', milestone: 'Slab', amount: 100000, paid: 0, status: 'Due', due: '2026-12-25', execEmail: 'exe@x.com' }

beforeEach(() => {
  fake.reset()
  during.letter = () => undefined
  set('allowlist/adm@x.com', { role: 'admin' })
  set('shared_documents/access', { doc: { users: [{ email: 'adm@x.com', roleId: 'admin', status: 'Active' }, { email: 'exe@x.com', roleId: 'executive', status: 'Active' }] } })
  set('crm_bookings/B1', { ...booking, number: 'B-1', dealId: 'D1' })
  set('crm_bookings/B2', { ...booking, number: 'B-2', dealId: 'D2' })
  set('crm_customers/C1', { applicants: [{ name: 'Ravi', email: 'r@example.com' }] })
})

describe('a cancelled booking owes nothing', () => {
  it('two bookings of one buyer: only the live one is demanded, reminded and alerted', async () => {
    set('crm_payments/P1', row)
    set('crm_payments/P2', { ...row, bookingId: 'B2' })
    cancel('B1')
    await runDemandDaily(fake.db, at('2026-12-24'))
    expect(under('crm_demands').map(demand => demand.bookingId)).toEqual(['B2'])
    expect(under('mail_outbox')).toHaveLength(1)
    await runCollectionAlerts(fake.db, morning('2026-12-27'))
    expect(new Set(under('notifications').map(item => item.bookingId))).toEqual(new Set(['B2']))
  })
  it('a part-paid instalment: nothing more is asked, the money received stays on the row', async () => {
    set('crm_payments/P1', { ...row, paid: 40000, paidPaise: 4000000, status: 'Partial' })
    await runDemandDaily(fake.db, at('2026-12-24'))
    cancel('B1')
    await runDemandDaily(fake.db, at('2026-12-25'))
    expect(under('crm_demands')[0].status).toBe('cancelled')
    expect(under('mail_outbox')).toHaveLength(1)
    expect(await runCollectionAlerts(fake.db, morning('2026-12-27'))).toBe(0)
    expect(fake.docs.get('crm_payments/P1')).toMatchObject({ paid: 40000, status: 'Partial' })
  })
  it('a row whose booking document is missing is still owed, and does not stop the job', async () => {
    set('crm_payments/P1', { ...row, bookingId: 'gone' })
    set('crm_payments/P2', { ...row, bookingId: 'B2' })
    expect(await runDemandDaily(fake.db, at('2026-12-24'))).toMatchObject({ demands: 2 })
  })
  it('cancelled while its letter is being made: the same run closes the demand and mails nobody', async () => {
    set('crm_payments/P1', row)
    during.letter = () => cancel('B1')
    expect(await runDemandDaily(fake.db, at('2026-12-24'))).toMatchObject({ reminders: 0 })
    expect(under('crm_demands')[0].status).toBe('cancelled')
    expect(under('mail_outbox')).toHaveLength(0)
  })
  it('a reminder still waiting in the mail queue is not sent after the cancellation', async () => {
    set('crm_payments/P1', row)
    set('shared_documents/crm_settings', { doc: { mail: { enabled: true, sender: 'office@example.com' } } })
    await runDemandDaily(fake.db, at('2026-12-24'))
    const [mail] = under('mail_outbox')
    cancel('B1')
    const sent: string[] = []
    await processMail(fake.db, mail.id, { now: at('2026-12-25'), send: (async (_: string, to: string) => { sent.push(to); return 'm1' }) as never }).catch(() => undefined)
    expect(sent).toEqual([])
  })
  it('an instalment from before rows named their booking is not chased once its deal is cancelled', async () => {
    const { bookingId: _, ...old } = row
    set('crm_bookings/B-D1', { ...booking, dealId: 'D1', status: 'cancelled', archived: true })
    set('crm_payments/D1-1', { ...old, dealId: 'D1' })
    expect(await runCollectionAlerts(fake.db, morning('2026-12-27'))).toBe(0)
  })
})

describe('what the buyer is asked for', () => {
  it('the reminder mail names the same amount as the demand, GST included', async () => {
    set('crm_payments/P1', { ...row, track: 'atb' })
    await runDemandDaily(fake.db, at('2026-12-24'))
    const [demand] = under('crm_demands')
    expect(demand.amountPaise).toBeGreaterThan(10000000)
    expect(under('mail_outbox')[0].body).toContain(pdfRupees(demand.amountPaise))
  })
  it('after a part payment too: the reminder asks for the rest with its GST', async () => {
    set('crm_payments/P1', { ...row, track: 'atb' })
    await runDemandDaily(fake.db, at('2026-12-22'))
    const [demand] = under('crm_demands')
    patch('crm_payments/P1', { paid: 50000, paidPaise: 5000000, status: 'Partial' })
    await runDemandDaily(fake.db, at('2026-12-24'))
    expect(under('mail_outbox').map(mail => mail.body).join('\n')).toContain(pdfRupees(demand.amountPaise / 2))
  })
})

describe('booking charges', () => {
  it('carry buyer, unit and owner, and follow a change of owner', async () => {
    const { id } = await charge('adm@x.com', { bookingId: 'B1', chargeType: 'Legal', amount: 1500, dueOn: '2026-12-01' })
    expect(fake.docs.get(`crm_payments/${id}`)).toMatchObject({ customer: 'Ravi', execEmail: 'exe@x.com', bookingId: 'B1' })
    await restampExec(fake.db, { bookingId: 'B1', dealId: 'D1', from: 'exe@x.com', to: 'new@x.com' })
    expect(fake.docs.get(`crm_payments/${id}`)!.execEmail).toBe('new@x.com')
  })
  it('an older charge without a deal follows through its booking', async () => {
    set('crm_payments/old', { ...row, kind: 'charge', chargeType: 'Legal', milestone: 'Legal', execEmail: undefined })
    await restampExec(fake.db, { bookingId: 'B1', from: 'exe@x.com', to: 'new@x.com' })
    expect(fake.docs.get('crm_payments/old')!.execEmail).toBe('new@x.com')
  })
  it('a booking with no customer and no unit still gets its charge', async () => {
    set('crm_bookings/B3', { status: 'confirmed', projectId: 'regal' })
    const { id } = await charge('adm@x.com', { bookingId: 'B3', chargeType: 'Legal', amount: 5 })
    expect(fake.docs.get(`crm_payments/${id}`)).toMatchObject({ customer: 'B3', execEmail: '' })
  })
  it.each([{ status: 'cancelled' }, { archived: true }])('none is added to a booking that is %o', async state => {
    patch('crm_bookings/B1', state)
    await expect(charge('adm@x.com', { bookingId: 'B1', chargeType: 'Legal', amount: 5 })).rejects.toThrow()
  })
})

describe('reads with 2,000 open instalments on 400 bookings', () => {
  const reads = async (work: () => Promise<unknown>) => {
    const seen: Record<string, number> = {}
    const doc = fake.db.doc
    fake.db.doc = (path: string) => { const ref = doc(path); return { ...ref, get: () => { seen[path.split('/')[0]] = (seen[path.split('/')[0]] ?? 0) + 1; return ref.get() } } }
    try { await work() } finally { fake.db.doc = doc }
    return seen
  }
  beforeEach(() => {
    for (let b = 0; b < 400; b += 1) {
      set(`crm_bookings/X${b}`, { ...booking, ...(b % 2 ? { status: 'cancelled', archived: true } : {}) })
      for (let p = 0; p < 5; p += 1) set(`crm_payments/X${b}-${p}`, { ...row, bookingId: `X${b}`, due: `2027-0${p + 1}-01`, needsCertification: true, rowKey: `k${p}` })
    }
  })
  it('the overdue alert reads each booking once', async () => {
    const seen = await reads(() => runCollectionAlerts(fake.db, morning('2027-09-01')))
    console.log('READS alerts', JSON.stringify(seen))
    expect(seen.crm_bookings).toBe(400)
  })
  it('the demand job reads each booking once and only for rows inside the window', async () => {
    const seen = await reads(() => runDemandDaily(fake.db, at('2026-12-28')))
    console.log('READS demands', JSON.stringify(seen))
    expect(seen.crm_bookings).toBe(400)
  })
})

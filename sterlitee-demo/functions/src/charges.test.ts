import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from './collection.testutil'

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('./collection.testutil')).firestoreMock)
vi.mock('firebase-admin/storage', async () => (await import('./collection.testutil')).storageMock)
vi.mock('./hr/pdf', () => ({ renderLetter: async () => new Uint8Array([1, 2, 3]) }))
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

vi.mock('../../src/firebase', () => ({ db: {}, functions: {}, auth: {}, storage: {}, app: {} }))
vi.mock('../../src/crm/receivablesClient', async importOriginal => ({ ...(await importOriginal<object>()), useCollection: () => ({ rows: [], loading: false, failed: false, retry: () => undefined }) }))

const { PAYMENTS_STORE } = await import('../../src/data/records')
const { CollectionsOverview } = await import('../../src/pages/Homes')
const { addCharge, applyAdvance } = await import('./charges')
const { recordReceipt } = await import('./receipts')
type Fn = (r: unknown) => Promise<any>
const as = (email: string, data: unknown) => ({ auth: { token: { email, email_verified: true } }, data })
const charge = (email: string, data: unknown) => (addCharge as unknown as Fn)(as(email, data))
const advance = (email: string, data: unknown) => (applyAdvance as unknown as Fn)(as(email, data))
const receipt = (data: unknown) => (recordReceipt as unknown as Fn)(as('adm@x.com', { mode: 'Cash', receivedOn: '2026-12-01', bookingId: 'B1', ...(data as object) }))
const row = (path: string) => fake.docs.get(path) as Record<string, any>
const applications = () => [...fake.docs.entries()].filter(([path]) => path.includes('/applications/')).map(([, data]) => data)

beforeEach(() => {
  fake.reset()
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/exe@x.com', { role: 'executive' })
  fake.docs.set('crm_bookings/B1', { execEmail: 'exe@x.com', number: 'B-1', customerId: 'C1', unitId: 'U1', projectId: 'regal', status: 'confirmed' })
  fake.docs.set('crm_customers/C1', { applicants: [{ name: 'Ravi' }] })
  fake.docs.set('crm_units/U1', { project: 'Regal Park', unitNo: '12' })
  const base = { bookingId: 'B1', customerId: 'C1', projectId: 'regal', paid: 0, status: 'Due' }
  fake.docs.set('crm_payments/P1', { ...base, milestone: 'Booking', due: '2026-12-01', amount: 1000, track: 'ats' })
  fake.docs.set('crm_payments/P2', { ...base, milestone: 'Slab', due: '2027-01-01', amount: 500, track: 'atb' })
  fake.docs.set('crm_payments/P3', { ...base, milestone: 'Later', due: '2027-02-01', amount: 400, track: 'ats' })
})

describe('addCharge', () => {
  it('adds a charge row with track and tags', async () => {
    const made = await charge('adm@x.com', { bookingId: 'B1', chargeType: 'Legal', amount: '1,500.50', track: 'atb', dueOn: '2027-03-01' })
    expect(row(`crm_payments/${made.id}`)).toMatchObject({ kind: 'charge', chargeType: 'Legal', amount: 1500.5, paidPaise: 0, track: 'atb', due: '2027-03-01', bookingId: 'B1', unitId: 'U1', projectId: 'regal', entityId: 'sterlitee-developers-llp', archived: false })
  })
  it('is role-checked and validates the input', async () => {
    await expect(charge('exe@x.com', { bookingId: 'B1', chargeType: 'Legal', amount: 5 })).rejects.toThrow('Not permitted')
    await expect(charge('adm@x.com', { bookingId: 'B1', chargeType: 'Nope', amount: 5 })).rejects.toThrow('charge type')
    await expect(charge('adm@x.com', { bookingId: 'B1', chargeType: 'Legal', amount: 0 })).rejects.toThrow()
    await expect(charge('adm@x.com', { bookingId: 'B1', chargeType: 'Legal', amount: -5 })).rejects.toThrow()
    await expect(charge('adm@x.com', { bookingId: 'B1', chargeType: 'Legal', amount: 5, track: 'x' })).rejects.toThrow('Track')
    await expect(charge('adm@x.com', { bookingId: 'NOPE', chargeType: 'Legal', amount: 5 })).rejects.toThrow('Booking not found')
  })
  it('refuses an archived charge type and a cancelled booking', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { lists: { chargeTypes: [{ id: 'Legal', label: 'Legal', active: false }] } } })
    await expect(charge('adm@x.com', { bookingId: 'B1', chargeType: 'Legal', amount: 5 })).rejects.toThrow('charge type')
    fake.docs.delete('shared_documents/crm_settings')
    fake.docs.set('crm_bookings/B1', { ...row('crm_bookings/B1'), status: 'cancelled' })
    await expect(charge('adm@x.com', { bookingId: 'B1', chargeType: 'Legal', amount: 5 })).rejects.toThrow('cancelled')
  })
  it('a receipt pays the charge row like any other', async () => {
    const made = await charge('adm@x.com', { bookingId: 'B1', chargeType: 'Legal', amount: 200, dueOn: '2026-11-01' })
    // A taxable charge is priced before GST: 200 + 18% = 236.
    const done = await receipt({ amount: 236 })
    expect(done.allocations).toEqual([{ rowId: made.id, amountPaise: 23600, taxablePaise: 20000 }])
    expect(done.advancePaise).toBe(0)
    expect(row(`crm_payments/${made.id}`)).toMatchObject({ paidPaise: 20000, status: 'Paid' })
  })
})

describe('applyAdvance', () => {
  it('applies the advance to open rows, entry by entry, and tracks what is left', async () => {
    const made = await receipt({ amount: 2000, track: 'ats' })
    // 1000 -> P1, 400 -> P3, 600 advance
    expect(made.advancePaise).toBe(60000)
    expect(row(`crm_receipts/${made.id}`)).toMatchObject({ advanceLeftPaise: 60000, track: 'ats' })
    fake.docs.set('crm_payments/P4', { bookingId: 'B1', customerId: 'C1', projectId: 'regal', paid: 0, status: 'Due', milestone: 'New', due: '2027-05-01', amount: 250, track: 'ats' })
    fake.docs.set('crm_payments/P5', { bookingId: 'B1', customerId: 'C1', projectId: 'regal', paid: 0, status: 'Due', milestone: 'Atb', due: '2027-05-01', amount: 250, track: 'atb' })
    const result = await advance('adm@x.com', { receiptId: made.id })
    expect(result).toMatchObject({ appliedPaise: 25000, advanceLeftPaise: 35000, allocations: [{ rowId: 'P4', amountPaise: 25000 }] })
    expect(row('crm_payments/P4')).toMatchObject({ paidPaise: 25000, status: 'Paid' })
    expect(row('crm_payments/P5').paidPaise ?? 0).toBe(0)
    expect(row(`crm_receipts/${made.id}`).advanceLeftPaise).toBe(35000)
    expect(row(`crm_receipts/${made.id}`).advancePaise).toBe(60000)
    expect(applications()).toHaveLength(1)
    expect(applications()[0]).toMatchObject({ amountPaise: 25000, status: 'active', by: 'adm@x.com' })
  })
  it('takes a partial amount and manual targets, and refuses too much', async () => {
    const made = await receipt({ amount: 3000 })
    fake.docs.set('crm_payments/P9', { bookingId: 'B1', customerId: 'C1', projectId: 'regal', paid: 0, status: 'Due', milestone: 'New', due: '2027-09-01', amount: 900 })
    expect(made.advancePaise).toBe(107500)
    await expect(advance('adm@x.com', { receiptId: made.id, amount: 1076 })).rejects.toThrow('more than the advance left')
    const result = await advance('adm@x.com', { receiptId: made.id, amount: 300, allocations: [{ rowId: 'P9', amount: 300 }] })
    expect(result).toMatchObject({ appliedPaise: 30000, advanceLeftPaise: 77500 })
    expect(row('crm_payments/P9').paidPaise).toBe(30000)
  })
  it('refuses when there is nothing to apply to, when nothing is left, and on a cancelled receipt', async () => {
    const made = await receipt({ amount: 2100 })
    await expect(advance('adm@x.com', { receiptId: made.id })).rejects.toThrow('no open row')
    fake.docs.set('crm_payments/P9', { bookingId: 'B1', customerId: 'C1', projectId: 'regal', paid: 0, status: 'Due', milestone: 'New', due: '2027-09-01', amount: 100 })
    await advance('adm@x.com', { receiptId: made.id, amount: 100 })
    fake.docs.set(`crm_receipts/${made.id}`, { ...row(`crm_receipts/${made.id}`), advanceLeftPaise: 0 })
    await expect(advance('adm@x.com', { receiptId: made.id })).rejects.toThrow('no advance left')
    fake.docs.set(`crm_receipts/${made.id}`, { ...row(`crm_receipts/${made.id}`), advanceLeftPaise: 500, status: 'cancelled' })
    await expect(advance('adm@x.com', { receiptId: made.id })).rejects.toThrow('cancelled')
    await expect(advance('exe@x.com', { receiptId: made.id })).rejects.toThrow('Not permitted')
  })
})

describe('a charge row on the Collections screens', () => {
  const stored = (id: string) => PAYMENTS_STORE.fromRemote({ added: [{ ...row(`crm_payments/${id}`), id, created: '2026-12-01T00:00:00Z' }] }).added as any[]
  it('keeps the buyer, the booking and the charge name, and counts in the overview totals', async () => {
    const made = await charge('adm@x.com', { bookingId: 'B1', chargeType: 'Legal', amount: 1500, dueOn: '2026-12-01' })
    const rows = stored(made.id)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ customer: 'Ravi', booking: '12', milestone: 'Legal', amount: 1500, status: 'Overdue', bookingId: 'B1', execEmail: 'exe@x.com' })
    const html = renderToStaticMarkup(createElement(CollectionsOverview, { store: { payments: rows } as never, onOpenCollections: () => undefined }))
    expect(html).toContain('<span class="stat-label">Overdue</span><strong class="stat-value">₹1,770</strong>')
    expect(html).toContain('Ravi')
  })
  it('shows the booking number when the buyer has no name', async () => {
    fake.docs.set('crm_customers/C1', { applicants: [] })
    const made = await charge('adm@x.com', { bookingId: 'B1', chargeType: 'Legal', amount: 5 })
    expect(stored(made.id)[0]).toMatchObject({ customer: 'B-1' })
  })
})

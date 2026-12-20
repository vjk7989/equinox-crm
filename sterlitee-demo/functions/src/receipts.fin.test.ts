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

const { recordReceipt } = await import('./receipts')
type Fn = (r: unknown) => Promise<any>
const as = (email: string, data: unknown) => ({ auth: { token: { email, email_verified: true } }, data })
const receipts = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('crm_receipts/')).map(([, data]) => data)

beforeEach(() => {
  fake.reset()
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('crm_bookings/B1', { execEmail: 'exe@x.com', number: 'B-1', customerId: 'C1', unitId: 'U1', status: 'confirmed', bookedOn: '2026-11-01' })
  fake.docs.set('crm_customers/C1', { applicants: [{ name: 'Ravi' }] })
  fake.docs.set('crm_units/U1', { project: 'Regal Park', unitNo: '12' })
  fake.docs.set('crm_payments/P1', { bookingId: 'B1', customerId: 'C1', projectId: 'regal', milestone: 'Booking', due: '2026-12-01', amount: 100000, paid: 0, status: 'Due' })
  const base = { bookingId: 'B1', customerId: 'C1', projectId: 'regal', paid: 0, status: 'Due', amount: 1000 }
  fake.docs.set('crm_payments/A1', { ...base, milestone: 'Land', due: '2026-12-10', track: 'ats' })
  fake.docs.set('crm_payments/A2', { ...base, milestone: 'Land 2', due: '2026-12-20', track: 'ats' })
  fake.docs.set('crm_payments/T1', { ...base, milestone: 'Build', due: '2026-12-05', track: 'atb' })
})
const pay = (data: unknown) => (recordReceipt as unknown as Fn)(as('adm@x.com', { bookingId: 'B1', mode: 'Cash', receivedOn: '2026-12-01', ...(data as object) }))
const row = (path: string) => fake.docs.get(path) as Record<string, any>
const stored = (id: string) => fake.docs.get(`crm_receipts/${id}`) as Record<string, any>

describe('receipt tags', () => {
  it('stamps the booking unit on the receipt', async () => {
    await (recordReceipt as unknown as Fn)(as('adm@x.com', { bookingId: 'B1', amount: 1000, mode: 'Cash', receivedOn: '2026-12-01' }))
    expect(receipts()[0]).toMatchObject({ unitId: 'U1', projectId: 'regal', bookingId: 'B1', entityId: 'sterlitee-developers-llp', reconciled: false, reconciledLineId: null })
  })
})

describe('track and manual allocation', () => {
  beforeEach(() => void fake.docs.delete('crm_payments/P1'))
  it('a tracked receipt only pays rows of that track and keeps the rest as advance', async () => {
    const done = await pay({ amount: 3000, track: 'atb' })
    // The construction row is priced before GST: 1,000 + 5% = 1,050.
    expect(done.allocations).toEqual([{ rowId: 'T1', amountPaise: 105000, taxablePaise: 100000 }])
    expect(stored(done.id)).toMatchObject({ track: 'atb', trackSplit: { ats: 0, atb: 105000, none: 0 }, advancePaise: 195000, advanceLeftPaise: 195000 })
  })
  it('an untracked receipt stores the exact split by track', async () => {
    const done = await pay({ amount: 2000 })
    expect(stored(done.id).trackSplit).toEqual({ ats: 95000, atb: 105000, none: 0 })
    expect(stored(done.id).track).toBeUndefined()
  })
  it('manual allocation fills the chosen rows first', async () => {
    const done = await pay({ amount: 1500, allocations: [{ rowId: 'A2', amount: 600 }] })
    expect(done.allocations).toEqual([{ rowId: 'A2', amountPaise: 60000 }, { rowId: 'T1', amountPaise: 90000, taxablePaise: 85714 }])
    expect(stored(done.id).trackSplit).toEqual({ ats: 60000, atb: 90000, none: 0 })
  })
  it('refuses bad tracks and bad allocations', async () => {
    await expect(pay({ amount: 10, track: 'foo' })).rejects.toThrow('Track')
    await expect(pay({ amount: 10, allocations: 'x' })).rejects.toThrow('Allocations')
    await expect(pay({ amount: 10, allocations: [{ rowId: 'A1', amount: 0 }] })).rejects.toThrow('more than 0')
    await expect(pay({ amount: 10, allocations: [{ rowId: 'A1', amount: 20 }] })).rejects.toThrow('exceed')
    await expect(pay({ amount: 100, allocations: [{ rowId: 'ZZ', amount: 20 }] })).rejects.toThrow('unknown target')
    await expect(pay({ amount: 100, track: 'atb', allocations: [{ rowId: 'A1', amount: 20 }] })).rejects.toThrow('unknown target')
    expect(receipts()).toHaveLength(0)
  })
})

describe('receipt tax snapshot', () => {
  beforeEach(() => {
    for (const id of ['P1', 'A1', 'A2']) fake.docs.delete(`crm_payments/${id}`)
    fake.docs.set('crm_payments/T1', { bookingId: 'B1', customerId: 'C1', projectId: 'regal', milestone: 'Build', due: '2026-12-05', amount: 1000, paid: 0, status: 'Due', track: 'atb' })
    fake.docs.set('crm_payments/L1', { bookingId: 'B1', customerId: 'C1', projectId: 'regal', milestone: 'Land', due: '2026-12-06', amount: 1000, paid: 0, status: 'Due', track: 'ats' })
  })
  it('splits the GST out of construction cash and leaves land exempt', async () => {
    const done = await pay({ amount: 2050 })
    expect(stored(done.id).tax).toMatchObject({ taxable: 200000, cgst: 2500, sgst: 2500, igst: 0 })
    expect(stored(done.id).tax.byRow.map((line: any) => [line.rowId, line.taxablePaise, line.gst.total])).toEqual([['T1', 100000, 5000], ['L1', 100000, 0]])
  })
  it('taxes the advance at the track default', async () => {
    const done = await pay({ amount: 3150, track: 'atb' })
    // 1050 to the construction row, 2100 advance at the construction default
    expect(stored(done.id)).toMatchObject({ advanceLeftPaise: 210000, tax: { taxable: 300000, cgst: 7500, sgst: 7500 } })
  })
  it('an advance with no track is exempt', async () => {
    const done = await pay({ amount: 3000 })
    expect(stored(done.id).tax).toMatchObject({ cgst: 2500, sgst: 2500, taxable: 295000 })
  })
  it('a later rate change leaves the stored tax alone; opening receipts carry none', async () => {
    const done = await pay({ amount: 1050, track: 'atb' })
    fake.docs.set('shared_documents/crm_settings', { doc: { finance: { tax: { trackDefault: { atb: { mode: 'exclusive', rateBp: 1800 } } } } } })
    expect(stored(done.id).tax.cgst).toBe(2500)
    const opening = await pay({ amount: 10, opening: true, track: 'atb' })
    expect(stored(opening.id).tax).toBeUndefined()
  })
  it('a charge row follows the charge type: taxable at the charge rate, non-taxable exempt', async () => {
    fake.docs.delete('crm_payments/T1'); fake.docs.delete('crm_payments/L1')
    fake.docs.set('crm_payments/C1', { bookingId: 'B1', customerId: 'C1', projectId: 'regal', kind: 'charge', chargeType: 'Legal', milestone: 'Legal', due: '2026-12-05', amount: 100, paid: 0, status: 'Due' })
    fake.docs.set('crm_payments/C2', { bookingId: 'B1', customerId: 'C1', projectId: 'regal', kind: 'charge', chargeType: 'Registration', milestone: 'Registration', due: '2026-12-06', amount: 500, paid: 0, status: 'Due' })
    const done = await pay({ amount: 618 })
    expect(stored(done.id).tax).toMatchObject({ taxable: 60000, cgst: 900, sgst: 900 })
  })
})

describe('rows priced before GST', () => {
  const only = (amountRupees: number, extra = {}) => {
    for (const id of ['P1', 'A1', 'A2', 'T1']) fake.docs.delete(`crm_payments/${id}`)
    fake.docs.set('crm_payments/T9', { bookingId: 'B1', customerId: 'C1', projectId: 'regal', milestone: 'Build', due: '2027-06-01', amount: amountRupees, paid: 0, status: 'Due', track: 'atb', ...extra })
  }
  const gst = (taxablePaise: number) => Math.floor((taxablePaise * 500 + 5000) / 10000)
  it('receiving the gross clears the row with no advance', async () => {
    only(1000000)
    const done = await pay({ amount: 1050000 })
    expect(done.advancePaise).toBe(0)
    expect(done.allocations).toEqual([{ rowId: 'T9', amountPaise: 105000000, taxablePaise: 100000000 }])
    expect(row('crm_payments/T9')).toMatchObject({ paidPaise: 100000000, status: 'Paid' })
    expect(stored(done.id)).toMatchObject({ advanceLeftPaise: 0, tax: { taxable: 100000000, cgst: 2500000, sgst: 2500000, igst: 0 } })
  })
  it('half the gross leaves exactly half the taxable outstanding', async () => {
    only(1000000)
    const done = await pay({ amount: 525000 })
    expect(done.advancePaise).toBe(0)
    expect(row('crm_payments/T9')).toMatchObject({ paidPaise: 50000000, paid: 500000, status: 'Partial' })
    expect(stored(done.id).tax).toMatchObject({ taxable: 50000000, cgst: 1250000, sgst: 1250000 })
    const rest = await pay({ amount: 525000 })
    expect(rest.advancePaise).toBe(0)
    expect(row('crm_payments/T9')).toMatchObject({ paidPaise: 100000000, status: 'Paid' })
  })
  it('more than the gross is advance', async () => {
    only(1000)
    const done = await pay({ amount: 1100 })
    expect(done.advancePaise).toBe(5000)
  })
  it('odd paise: paying the exact gross always settles the row, the GST takes the rounding', async () => {
    only(333.33)
    const done = await pay({ amount: 350 })
    expect(done.advancePaise).toBe(0)
    expect(row('crm_payments/T9')).toMatchObject({ paidPaise: 33333, status: 'Paid' })
    expect(stored(done.id).tax).toMatchObject({ taxable: 33333, cgst: 833, sgst: 834 })
  })
  it('odd paise in two parts still ends at zero', async () => {
    only(1000.01)
    await pay({ amount: 500 })
    const left = 100001 - row('crm_payments/T9').paidPaise
    const gross = left + gst(left)
    const done = await pay({ amount: gross / 100 })
    expect(done.advancePaise).toBe(0)
    expect(row('crm_payments/T9')).toMatchObject({ paidPaise: 100001, status: 'Paid' })
  })
  it('inclusive rows are paid at face value', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { finance: { tax: { rowTax: { slab: { mode: 'inclusive', rateBp: 500 } } } } } })
    only(1050, { rowKey: 'slab' })
    const done = await pay({ amount: 1050 })
    expect(done.advancePaise).toBe(0)
    expect(done.allocations).toEqual([{ rowId: 'T9', amountPaise: 105000 }])
    expect(stored(done.id).tax).toMatchObject({ taxable: 100000, cgst: 2500, sgst: 2500 })
  })
})

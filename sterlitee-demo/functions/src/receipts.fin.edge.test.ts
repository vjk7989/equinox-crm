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

const { recordReceipt, cancelReceipt } = await import('./receipts')
const { applyAdvance } = await import('./charges')
const { crmApprovalDecide } = await import('./crmApprovals')
const { negateTax } = await import('./crm/taxSnapshot')
type Fn = (r: unknown) => Promise<any>
type Data = Record<string, any>
const as = (email: string, data: unknown) => ({ auth: { token: { email, email_verified: true } }, data })
const pay = (data: unknown) => (recordReceipt as unknown as Fn)(as('adm@x.com', { bookingId: 'B1', mode: 'Cash', receivedOn: '2026-12-01', ...(data as object) }))
const cancel = (receiptId: string) => (cancelReceipt as unknown as Fn)(as('adm@x.com', { receiptId, reason: 'Cheque bounced' }))
const approve = (id: string) => (crmApprovalDecide as unknown as Fn)(as('boss@x.com', { id, decision: 'approve' }))
const advance = (data: unknown) => (applyAdvance as unknown as Fn)(as('adm@x.com', data))
const row = (path: string) => fake.docs.get(path) as Data
const stored = (id: string) => row(`crm_receipts/${id}`)
const dump = () => new Map([...fake.docs.entries()].map(([path, data]) => [path, structuredClone(data)]))
const receipts = () => [...fake.docs.keys()].filter(path => /^crm_receipts\/[^/]+$/.test(path))
const cancelAndApprove = async (id: string) => {
  const made = await cancel(id)
  await approve(made.id)
  return stored(stored(id).reversalId)
}

beforeEach(() => {
  fake.reset()
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/boss@x.com', { role: 'admin' })
  fake.docs.set('crm_bookings/B1', { execEmail: 'exe@x.com', number: 'B-1', customerId: 'C1', unitId: 'U1', status: 'confirmed', bookedOn: '2026-11-01' })
  fake.docs.set('crm_customers/C1', { applicants: [{ name: 'Ravi' }] })
  fake.docs.set('crm_units/U1', { project: 'Regal Park', unitNo: '12' })
  const base = { bookingId: 'B1', customerId: 'C1', projectId: 'regal', paid: 0, status: 'Due', amount: 1000 }
  // Due dates in the future so a row's status after a cancel is decided by what it holds, not by the clock.
  fake.docs.set('crm_payments/A1', { ...base, milestone: 'Land', due: '2027-06-10', track: 'ats' })
  fake.docs.set('crm_payments/A2', { ...base, milestone: 'Land 2', due: '2027-06-20', track: 'ats' })
  fake.docs.set('crm_payments/T1', { ...base, milestone: 'Build', due: '2027-06-05', track: 'atb', paid: 123.45, paidPaise: 12345, status: 'Partial' })
})

describe('manual allocations at the limit', () => {
  it('allocations summing exactly to the amount leave no advance', async () => {
    // updated for before-GST model (user decision 21 Dec)
    const done = await pay({ amount: '1500.50', allocations: [{ rowId: 'A2', amount: 1000 }, { rowId: 'T1', amount: '500.50' }] })
    // T1 is priced before GST: 500.50 gross pays 476.67 of the row, the rest is GST.
    expect(done.allocations).toEqual([{ rowId: 'A2', amountPaise: 100000 }, { rowId: 'T1', amountPaise: 50050, taxablePaise: 47667 }])
    expect(stored(done.id)).toMatchObject({ advancePaise: 0, advanceLeftPaise: 0, trackSplit: { ats: 100000, atb: 50050, none: 0 } })
    expect(row('crm_payments/A2')).toMatchObject({ paidPaise: 100000, status: 'Paid' })
    expect(row('crm_payments/T1').paidPaise).toBe(12345 + 47667)
    expect(row('crm_payments/A1').paidPaise).toBeUndefined()
  })
  it('allocations one paisa over the amount are refused and nothing is written (no number used)', async () => {
    const before = dump()
    await expect(pay({ amount: '1500.50', allocations: [{ rowId: 'A2', amount: 1000 }, { rowId: 'T1', amount: '500.51' }] })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(dump()).toEqual(before)
  })
  it('a row takes exactly its outstanding, and one paisa more is refused', async () => {
// updated for before-GST model (user decision 21 Dec)
    // T1 owes 1000.00 - 123.45 = 876.55 before GST, 920.38 with its 5% (43.83).
    await expect(pay({ amount: 1000, allocations: [{ rowId: 'T1', amount: '920.39' }] })).rejects.toThrow('exceeds outstanding')
    const done = await pay({ amount: 1000, allocations: [{ rowId: 'T1', amount: '920.38' }] })
    expect(row('crm_payments/T1')).toMatchObject({ paidPaise: 100000, status: 'Paid' })
    expect(done.allocations[0]).toEqual({ rowId: 'T1', amountPaise: 92038, taxablePaise: 87655 })
  })
  it('two entries for one row are added up before the outstanding check', async () => {
    await expect(pay({ amount: 1500, allocations: [{ rowId: 'A1', amount: 600 }, { rowId: 'A1', amount: '400.01' }] })).rejects.toThrow('exceeds outstanding')
    const done = await pay({ amount: 1000, allocations: [{ rowId: 'A1', amount: 600 }, { rowId: 'A1', amount: 400 }] })
    expect(done.allocations).toEqual([{ rowId: 'A1', amountPaise: 100000 }])
  })
  it('an empty allocation list behaves like none', async () => {
    const done = await pay({ amount: 1000, allocations: [] })
// updated for before-GST model (user decision 21 Dec)
    expect(done.allocations).toEqual([{ rowId: 'T1', amountPaise: 92038, taxablePaise: 87655 }, { rowId: 'A1', amountPaise: 7962 }])
  })
  it('101 allocation lines are refused', async () => {
    await expect(pay({ amount: 1000, allocations: Array.from({ length: 101 }, () => ({ rowId: 'A1', amount: '0.01' })) })).rejects.toThrow('up to 100')
  })
})

describe('allocations under a track filter', () => {
  it('a target on the other track is refused even though the amount fits', async () => {
    await expect(pay({ amount: 500, track: 'ats', allocations: [{ rowId: 'T1', amount: 100 }] })).rejects.toThrow('unknown target')
    expect(receipts()).toHaveLength(0)
  })
  it('targets fill first, then only rows of the track; the oldest other-track row is skipped', async () => {
    const done = await pay({ amount: 1500, track: 'ats', allocations: [{ rowId: 'A2', amount: 1000 }] })
    expect(done.allocations).toEqual([{ rowId: 'A2', amountPaise: 100000 }, { rowId: 'A1', amountPaise: 50000 }])
    expect(row('crm_payments/T1').paidPaise).toBe(12345)
    expect(stored(done.id).trackSplit).toEqual({ ats: 150000, atb: 0, none: 0 })
  })
  it('what the track cannot take stays as advance, taxed at that track default', async () => {
    const done = await pay({ amount: 1000, track: 'atb', allocations: [{ rowId: 'T1', amount: '876.55' }] })
// updated for before-GST model (user decision 21 Dec)
    // The target is 876.55 gross; the rest of the 1,000 first completes T1 (920.38 with GST), the remaining 79.62 is advance.
    expect(stored(done.id)).toMatchObject({ advancePaise: 7962, advanceLeftPaise: 7962, trackSplit: { ats: 0, atb: 92038, none: 0 } })
    const tax = stored(done.id).tax
    expect(tax.taxable + tax.cgst + tax.sgst + tax.igst).toBe(100000)
  })
})

describe('rupees to paise', () => {
  it('a third decimal is refused, never rounded (string or number, amount or allocation)', async () => {
    const before = dump()
    await expect(pay({ amount: '1000.005' })).rejects.toThrow('2 decimals')
    await expect(pay({ amount: 1000.005 })).rejects.toThrow('2 decimals')
    await expect(pay({ amount: '0.005' })).rejects.toThrow('2 decimals')
    await expect(pay({ amount: 10, allocations: [{ rowId: 'A1', amount: 0.005 }] })).rejects.toThrow('2 decimals')
    expect(dump()).toEqual(before)
  })
  it('float-looking inputs land on the exact paisa', async () => {
// updated for before-GST model (user decision 21 Dec)
    // Gross amounts are exact; T1 is priced before GST so each also carries its taxable part.
    expect((await pay({ amount: 19.99 })).allocations).toEqual([{ rowId: 'T1', amountPaise: 1999, taxablePaise: 1904 }])
    expect((await pay({ amount: 0.29 })).allocations).toEqual([{ rowId: 'T1', amountPaise: 29, taxablePaise: 28 }])
    expect((await pay({ amount: '0.01' })).allocations).toEqual([{ rowId: 'T1', amountPaise: 1, taxablePaise: 1 }])
    expect(row('crm_payments/T1').paidPaise).toBe(12345 + 1904 + 28 + 1)
  })
  it('zero and negative amounts are refused', async () => {
    for (const amount of [0, '0.00', -1, '-0.01', '', null, 'abc', Number.NaN]) await expect(pay({ amount })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(receipts()).toHaveLength(0)
  })
})

describe('advance with tax', () => {
  beforeEach(() => fake.docs.set('crm_payments/T1', { ...row('crm_payments/T1'), paid: 1000, paidPaise: 100000, status: 'Paid' }))
  it('an all-advance construction receipt with odd paise splits GST inside the cash and adds back to the amount', async () => {
    const done = await pay({ amount: '105.21', track: 'atb' })
    expect(done.allocations).toEqual([])
    // 10521 gross at 5% inclusive: GST 501 (250 + 251), taxable 10020
    expect(stored(done.id).tax).toMatchObject({ taxable: 10020, cgst: 250, sgst: 251, igst: 0 })
    expect(stored(done.id)).toMatchObject({ advancePaise: 10521, advanceLeftPaise: 10521, trackSplit: { ats: 0, atb: 0, none: 0 } })
  })
  it('a land advance is exempt', async () => {
    const done = await pay({ amount: 5000, track: 'ats' })
    expect(stored(done.id)).toMatchObject({ advancePaise: 300000, tax: { taxable: 500000, cgst: 0, sgst: 0, igst: 0 } })
  })
  it('one paisa of construction advance carries no GST and taxable 1', async () => {
    const done = await pay({ amount: '0.01', track: 'atb' })
    expect(stored(done.id).tax).toMatchObject({ taxable: 1, cgst: 0, sgst: 0 })
  })
})

describe('cancel reverses everything the receipt did', () => {
  const KEYS = ['A1', 'A2', 'T1', 'P4', 'P5'] as const
  const setup = async () => {
// updated for before-GST model (user decision 21 Dec)
    // Targets T1 876.55 and A1 500 first, the rest by due date (T1 to its 920.38 gross, A1, A2), 256.17 left as advance.
    const done = await pay({ amount: '3176.55', allocations: [{ rowId: 'T1', amount: '876.55' }, { rowId: 'A1', amount: 500 }] })
    expect(stored(done.id)).toMatchObject({ advancePaise: 25617, trackSplit: { ats: 200000, atb: 92038, none: 0 } })
    // Rows added after the receipt (a charge, an untracked row) take part of the advance.
    fake.docs.set('crm_payments/P4', { bookingId: 'B1', customerId: 'C1', projectId: 'regal', paid: 0, status: 'Due', amount: 1000, milestone: 'Extra', due: '2027-07-01', track: 'ats' })
    fake.docs.set('crm_payments/P5', { bookingId: 'B1', customerId: 'C1', projectId: 'regal', paid: 0, status: 'Due', amount: 50, milestone: 'Misc', due: '2027-07-02' })
    const before = Object.fromEntries(KEYS.map(key => [key, structuredClone(row(`crm_payments/${key}`))])) as Record<(typeof KEYS)[number], Data>
    // Prior values for rows the receipt paid are what they held before the receipt.
    before.A1 = { paid: 0, status: 'Due' }
    before.A2 = { paid: 0, status: 'Due' }
    before.T1 = { paid: 123.45, paidPaise: 12345, status: 'Partial' }
    await expect(advance({ receiptId: done.id, amount: '256.18' })).rejects.toThrow('more than the advance left')
    const applied = await advance({ receiptId: done.id, amount: 250, allocations: [{ rowId: 'P5', amount: 50 }] })
    expect(applied).toMatchObject({ allocations: [{ rowId: 'P5', amountPaise: 5000 }, { rowId: 'P4', amountPaise: 20000 }], advanceLeftPaise: 617 })
    return { id: done.id, before }
  }

  it('every row returns to its prior paid amount and status', async () => {
    const { id, before } = await setup()
    await cancelAndApprove(id)
    for (const key of KEYS) {
      const prior = before[key]
      expect(row(`crm_payments/${key}`)).toMatchObject({ paidPaise: prior.paidPaise ?? Math.round(prior.paid * 100), paid: prior.paid, status: prior.status })
    }
    expect(stored(id)).toMatchObject({ status: 'cancelled', advanceLeftPaise: 0 })
  })
  it('the reversal negates amount, advance, trackSplit and every tax field exactly', async () => {
    const { id } = await setup()
    const original = structuredClone(stored(id))
    const reversal = await cancelAndApprove(id)
    expect(reversal.amountPaise).toBe(-original.amountPaise)
    expect(reversal.advancePaise).toBe(-original.advancePaise)
    for (const key of ['ats', 'atb', 'none']) expect(reversal.trackSplit[key] + original.trackSplit[key]).toBe(0)
    expect(reversal.tax).toEqual(negateTax(original.tax))
    for (const key of ['taxable', 'cgst', 'sgst', 'igst']) expect(reversal.tax[key] + original.tax[key]).toBe(0)
    reversal.tax.byRow.forEach((line: Data, index: number) => {
      expect(line.rowId).toBe(original.tax.byRow[index].rowId)
      expect(line.taxablePaise + original.tax.byRow[index].taxablePaise).toBe(0)
      expect(line.gst.total + original.tax.byRow[index].gst.total).toBe(0)
    })
  })
  it('a rate change between the receipt and the cancel does not change what is reversed', async () => {
    const { id } = await setup()
    const original = structuredClone(stored(id))
    fake.docs.set('shared_documents/crm_settings', { doc: { finance: { tax: { trackDefault: { atb: { mode: 'exclusive', rateBp: 1800 } } } } } })
    const reversal = await cancelAndApprove(id)
    expect(stored(id).tax).toEqual(original.tax)
    expect(reversal.tax).toEqual(negateTax(original.tax))
  })
  it('cancel then cancel again: the second is refused and nothing more is written', async () => {
    const { id } = await setup()
    await cancelAndApprove(id)
    const after = dump()
    await expect(cancel(id)).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(cancel(stored(id).reversalId)).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(dump()).toEqual(after)
  })
  it('applyAdvance on the cancelled receipt or its reversal is refused', async () => {
    const { id } = await setup()
    await cancelAndApprove(id)
    await expect(advance({ receiptId: id })).rejects.toThrow('cancelled')
    await expect(advance({ receiptId: stored(id).reversalId })).rejects.toThrow('cancelled')
  })
  it('reconciled flags on other records, and on the original, are left alone', async () => {
    const { id } = await setup()
    fake.docs.set(`crm_receipts/${id}`, { ...stored(id), reconciled: true, reconciledLineId: 'L1' })
    fake.docs.set('crm_receipts/OTHER', { bookingId: 'B9', status: 'active', amountPaise: 5, reconciled: true, reconciledLineId: 'L2' })
    const reversal = await cancelAndApprove(id)
    expect(stored(id)).toMatchObject({ reconciled: true, reconciledLineId: 'L1' })
    expect(stored('OTHER')).toEqual({ bookingId: 'B9', status: 'active', amountPaise: 5, reconciled: true, reconciledLineId: 'L2' })
    expect(reversal).toMatchObject({ reconciled: false, reconciledLineId: null })
    for (const key of KEYS) expect(row(`crm_payments/${key}`).reconciled).toBeUndefined()
  })
  it('nothing is deleted: every document from before the cancel is still there', async () => {
    const { id } = await setup()
    const before = [...fake.docs.keys()]
    const original = structuredClone(stored(id))
    await cancelAndApprove(id)
    for (const path of before) expect(fake.docs.has(path)).toBe(true)
    // Only status fields change on the original; its amounts and snapshots stay as they were.
    const { status, advanceLeftPaise, cancelledBy, cancelledAt, reversalId, approvalId, ...rest } = stored(id)
    const { status: _s, advanceLeftPaise: _a, ...kept } = original
    expect(rest).toEqual(kept)
    expect(stored(id).advancePaise).toBe(original.advancePaise)
  })
})

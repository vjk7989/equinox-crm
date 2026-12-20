import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from '../collection.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../collection.testutil')).firestoreMock)
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})
const submitServerApproval = vi.fn(async () => ({ id: 'AP1' }))
vi.mock('../crmApprovals', () => ({ submitServerApproval }))

const { vendorPaymentRequest, vendorPaymentRecord, vendorPaymentReverse } = await import('./vendorPayments')
type Fn = (r: unknown) => Promise<any>
const call = (fn: unknown, email: string, data: unknown) => (fn as Fn)({ auth: { token: { email, email_verified: true } }, data })
const payments = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('crm_vendor_payments/'))
const bill = (net: number, extra: Record<string, unknown> = {}) => ({ vendorId: 'V1', entityId: 'sterlitee-developers-llp', projectId: 'regal', netPayablePaise: net, paidPaise: 0, status: 'open', ...extra })
const request = (allocations: unknown, vendorId = 'V1') => call(vendorPaymentRequest, 'acc@x.com', { vendorId, allocations })
const approve = (id: string) => fake.docs.set(`crm_vendor_payments/${id}`, { ...fake.docs.get(`crm_vendor_payments/${id}`), status: 'approved' })
const record = (id: string, extra: Record<string, unknown> = {}) => call(vendorPaymentRecord, 'acc@x.com', { id, mode: 'NEFT', reference: 'UTR1', paidOn: '2026-12-10', ...extra })
const approved = async (allocations: unknown) => { const { id } = await request(allocations); approve(id); return id }

beforeEach(() => {
  fake.reset()
  submitServerApproval.mockClear()
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('crm_vendors/V1', { name: 'Shree' })
  fake.docs.set('crm_vendors/V2', { name: 'Other' })
  fake.docs.set('crm_bills/B1', bill(100_000))
  fake.docs.set('crm_bills/B2', bill(50_000))
  fake.docs.set('crm_bills/OTHER', bill(50_000, { vendorId: 'V2' }))
})
afterEach(() => { vi.useRealTimers() })

describe('request: one vendor only', () => {
  it('mixed vendors in one request are refused, nothing stored, no approval', async () => {
    await expect(request([{ billId: 'B1', amount: 1 }, { billId: 'OTHER', amount: 1 }])).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(request([{ billId: 'OTHER', amount: 1 }, { billId: 'B1', amount: 1 }])).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(payments()).toHaveLength(0)
    expect(submitServerApproval).not.toHaveBeenCalled()
  })
  it('a bill of the vendor asked for, under another vendor id, is refused', async () => {
    await expect(request([{ billId: 'B1', amount: 1 }], 'V2')).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('an unknown bill or vendor is refused', async () => {
    await expect(request([{ billId: 'NOPE', amount: 1 }])).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(request([{ billId: 'B1', amount: 1 }], 'V9')).rejects.toMatchObject({ code: 'not-found' })
  })
  it('null, non-array and zero allocations are refused', async () => {
    for (const allocations of [null, undefined, 'B1', {}, [{ billId: 'B1', amount: 0 }], [{ billId: 'B1' }], [{ amount: 1 }]]) await expect(request(allocations)).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(payments()).toHaveLength(0)
  })
})

describe('request: exactly the outstanding vs 1 paisa over', () => {
  it('no other holds: equal is fine, 1 paisa over is refused', async () => {
    await expect(request([{ billId: 'B1', amount: '1000.01' }])).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(request([{ billId: 'B1', amount: '1000.00' }])).resolves.toMatchObject({ amountPaise: 100_000 })
  })
  it('a part-paid bill: outstanding is net minus paid', async () => {
    fake.docs.set('crm_bills/B1', bill(100_000, { paidPaise: 30_000, status: 'part-paid' }))
    await expect(request([{ billId: 'B1', amount: '700.01' }])).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(request([{ billId: 'B1', amount: 700 }])).resolves.toMatchObject({ amountPaise: 70_000 })
  })
  it('amounts held by other requested and approved payments count', async () => {
    fake.docs.set('crm_vendor_payments/H1', { vendorId: 'V1', status: 'requested', allocations: [{ billId: 'B1', amountPaise: 25_000 }] })
    fake.docs.set('crm_vendor_payments/H2', { vendorId: 'V1', status: 'approved', allocations: [{ billId: 'B1', amountPaise: 15_000 }] })
    await expect(request([{ billId: 'B1', amount: '600.01' }])).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(request([{ billId: 'B1', amount: 600 }])).resolves.toHaveProperty('id')
    await expect(request([{ billId: 'B1', amount: '0.01' }])).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('rejected, paid and reversed payments do not hold', async () => {
    fake.docs.set('crm_vendor_payments/R1', { vendorId: 'V1', status: 'rejected', allocations: [{ billId: 'B1', amountPaise: 100_000 }] })
    fake.docs.set('crm_vendor_payments/R2', { vendorId: 'V1', status: 'reversed', allocations: [{ billId: 'B1', amountPaise: 100_000 }] })
    fake.docs.set('crm_vendor_payments/R3', { vendorId: 'V1', status: 'reversed', reversalOf: 'R2', allocations: [{ billId: 'B1', amountPaise: -100_000 }] })
    await expect(request([{ billId: 'B1', amount: 1000 }])).resolves.toHaveProperty('id')
  })
  it('one line over fails the whole request even if the other line fits', async () => {
    await expect(request([{ billId: 'B2', amount: 500 }, { billId: 'B1', amount: '1000.01' }])).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(payments()).toHaveLength(0)
  })
  it('two simultaneous requests for the full outstanding: only one is held', async () => {
    const results = await Promise.allSettled([request([{ billId: 'B1', amount: 1000 }]), request([{ billId: 'B1', amount: 1000 }])])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  })
})

describe('record', () => {
  it('before approval it is refused and bills are untouched', async () => {
    const { id } = await request([{ billId: 'B1', amount: 600 }])
    await expect(record(id)).rejects.toMatchObject({ code: 'failed-precondition' })
    fake.docs.set(`crm_vendor_payments/${id}`, { ...fake.docs.get(`crm_vendor_payments/${id}`), status: 'rejected' })
    await expect(record(id)).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(fake.docs.get('crm_bills/B1')).toMatchObject({ paidPaise: 0, status: 'open' })
  })
  it('recording twice does not pay the bill twice or renumber', async () => {
    const id = await approved([{ billId: 'B1', amount: 600 }])
    const first = await record(id)
    await expect(record(id, { reference: 'UTR2' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(fake.docs.get('crm_bills/B1')).toMatchObject({ paidPaise: 60_000, status: 'part-paid' })
    expect(fake.docs.get(`crm_vendor_payments/${id}`)).toMatchObject({ number: first.number, reference: 'UTR1', series: 'payment' })
  })
  it('two simultaneous records: one succeeds, the bill is paid once', async () => {
    const id = await approved([{ billId: 'B1', amount: 600 }])
    const results = await Promise.allSettled([record(id), record(id)])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(fake.docs.get('crm_bills/B1')?.paidPaise).toBe(60_000)
  })
  it('stores reconciled false and reconciledLineId null', async () => {
    const id = await approved([{ billId: 'B1', amount: 600 }])
    await record(id)
    const stored = fake.docs.get(`crm_vendor_payments/${id}`)!
    expect(stored.reconciled).toBe(false)
    expect(stored).toHaveProperty('reconciledLineId', null)
  })
  it('the request cannot pre-set reconciled', async () => {
    const id = await approved([{ billId: 'B1', amount: 600 }])
    await record(id, { reconciled: true, reconciledLineId: 'L9' })
    expect(fake.docs.get(`crm_vendor_payments/${id}`)).toMatchObject({ reconciled: false, reconciledLineId: null })
  })
  it('paying exactly the outstanding marks the bill paid', async () => {
    const id = await approved([{ billId: 'B2', amount: 500 }])
    await record(id)
    expect(fake.docs.get('crm_bills/B2')).toMatchObject({ paidPaise: 50_000, status: 'paid' })
  })
})

describe('record: mode and reference', () => {
  it('Cash without a reference is accepted', async () => {
    const id = await approved([{ billId: 'B1', amount: 600 }])
    await expect(record(id, { mode: 'Cash', reference: '' })).resolves.toHaveProperty('number')
    expect(fake.docs.get(`crm_vendor_payments/${id}`)).toMatchObject({ mode: 'Cash', reference: '' })
  })
  it('every other mode without a reference (or only spaces) is refused', async () => {
    const id = await approved([{ billId: 'B1', amount: 600 }])
    for (const mode of ['NEFT', 'RTGS', 'Cheque', 'UPI', 'Card']) {
      await expect(record(id, { mode, reference: '' })).rejects.toMatchObject({ code: 'invalid-argument' })
      await expect(record(id, { mode, reference: '   ' })).rejects.toMatchObject({ code: 'invalid-argument' })
      await expect(record(id, { mode, reference: undefined })).rejects.toMatchObject({ code: 'invalid-argument' })
    }
    expect(fake.docs.get(`crm_vendor_payments/${id}`)?.status).toBe('approved')
  })
  it('a mode not in the list, or in another case, is refused', async () => {
    const id = await approved([{ billId: 'B1', amount: 600 }])
    await expect(record(id, { mode: 'cash', reference: '' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(record(id, { mode: '' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('an archived Cash mode is refused', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { lists: { paymentModes: [{ id: 'Cash', label: 'Cash', active: false }] } } })
    const id = await approved([{ billId: 'B1', amount: 600 }])
    await expect(record(id, { mode: 'Cash', reference: '' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('record: paid date in IST', () => {
  it('tomorrow is refused, today is fine, both sides of IST midnight', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-21T18:00:00Z')) // 23:30 IST on the 21st
    const id = await approved([{ billId: 'B1', amount: 600 }])
    await expect(record(id, { paidOn: '2026-12-22' })).rejects.toMatchObject({ code: 'invalid-argument' })
    vi.setSystemTime(new Date('2026-12-21T18:31:00Z')) // 00:01 IST on the 22nd
    await expect(record(id, { paidOn: '2026-12-23' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(record(id, { paidOn: '2026-12-22' })).resolves.toHaveProperty('number')
  })
  it('malformed dates are refused', async () => {
    const id = await approved([{ billId: 'B1', amount: 600 }])
    for (const paidOn of ['', '10/12/2026', '2026-12-1', undefined]) await expect(record(id, { paidOn })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('an out-of-range month or day is invalid-argument, not an internal error', async () => {
    const id = await approved([{ billId: 'B1', amount: 600 }])
    for (const paidOn of ['2026-13-01', '2026-12-32', '2026-00-10']) await expect(record(id, { paidOn })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('reverse', () => {
  it('recomputes the bills back exactly, including a bill part-paid before', async () => {
    fake.docs.set('crm_bills/B1', bill(100_000, { paidPaise: 10_000, status: 'part-paid' }))
    const before = { B1: structuredClone(fake.docs.get('crm_bills/B1')), B2: structuredClone(fake.docs.get('crm_bills/B2')) }
    const id = await approved([{ billId: 'B1', amount: 900 }, { billId: 'B2', amount: 500 }])
    await record(id)
    expect(fake.docs.get('crm_bills/B1')).toMatchObject({ paidPaise: 100_000, status: 'paid' })
    expect(fake.docs.get('crm_bills/B2')).toMatchObject({ paidPaise: 50_000, status: 'paid' })
    await call(vendorPaymentReverse, 'acc@x.com', { id, reason: 'bounced' })
    expect(fake.docs.get('crm_bills/B1')).toMatchObject({ paidPaise: before.B1!.paidPaise, status: 'part-paid' })
    expect(fake.docs.get('crm_bills/B2')).toMatchObject({ paidPaise: before.B2!.paidPaise, status: 'open' })
  })
  it('after a reversal the full amount can be requested again', async () => {
    const id = await approved([{ billId: 'B1', amount: 1000 }])
    await record(id)
    await call(vendorPaymentReverse, 'acc@x.com', { id, reason: 'wrong' })
    await expect(request([{ billId: 'B1', amount: 1000 }])).resolves.toHaveProperty('id')
  })
  it('a reconciled original keeps its flags; the reversal entry starts unreconciled', async () => {
    const id = await approved([{ billId: 'B1', amount: 600 }])
    await record(id)
    fake.docs.set(`crm_vendor_payments/${id}`, { ...fake.docs.get(`crm_vendor_payments/${id}`), reconciled: true, reconciledLineId: 'L1' })
    const out = await call(vendorPaymentReverse, 'acc@x.com', { id, reason: 'bounced' })
    expect(fake.docs.get(`crm_vendor_payments/${id}`)).toMatchObject({ reconciled: true, reconciledLineId: 'L1', status: 'reversed' })
    const reversal = fake.docs.get(`crm_vendor_payments/${out.reversalId}`)!
    expect(reversal).toMatchObject({ reconciled: false, reversalOf: id, amountPaise: -60_000, allocations: [{ billId: 'B1', amountPaise: -60_000 }] })
    expect(reversal).toHaveProperty('reconciledLineId', null)
  })
  it('an unreconciled original stays unreconciled', async () => {
    const id = await approved([{ billId: 'B1', amount: 600 }])
    await record(id)
    await call(vendorPaymentReverse, 'acc@x.com', { id, reason: 'x' })
    expect(fake.docs.get(`crm_vendor_payments/${id}`)).toMatchObject({ reconciled: false, reconciledLineId: null })
  })
  it('the reversal entry itself cannot be reversed', async () => {
    const id = await approved([{ billId: 'B1', amount: 600 }])
    await record(id)
    const out = await call(vendorPaymentReverse, 'acc@x.com', { id, reason: 'x' })
    await expect(call(vendorPaymentReverse, 'acc@x.com', { id: out.reversalId, reason: 'y' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(fake.docs.get('crm_bills/B1')).toMatchObject({ paidPaise: 0, status: 'open' })
  })
  it('a whitespace reason, an unknown id and an approved-not-paid payment are refused', async () => {
    const id = await approved([{ billId: 'B1', amount: 600 }])
    await expect(call(vendorPaymentReverse, 'acc@x.com', { id, reason: '   ' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(vendorPaymentReverse, 'acc@x.com', { id: 'nope', reason: 'x' })).rejects.toMatchObject({ code: 'not-found' })
    await expect(call(vendorPaymentReverse, 'acc@x.com', { id, reason: 'x' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(payments()).toHaveLength(1)
  })
})

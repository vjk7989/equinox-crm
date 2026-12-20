import { beforeEach, describe, expect, it, vi } from 'vitest'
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

beforeEach(() => {
  fake.reset()
  submitServerApproval.mockClear()
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('allowlist/exe@x.com', { role: 'executive' })
  fake.docs.set('crm_vendors/V1', { name: 'Shree' })
  fake.docs.set('crm_bills/B1', bill(100_000))
  fake.docs.set('crm_bills/B2', bill(50_000))
  fake.docs.set('crm_bills/OTHER', bill(50_000, { vendorId: 'V2' }))
})

const request = (allocations: unknown = [{ billId: 'B1', amount: 600 }, { billId: 'B2', amount: 500 }]) => call(vendorPaymentRequest, 'acc@x.com', { vendorId: 'V1', allocations })
const approve = (id: string) => fake.docs.set(`crm_vendor_payments/${id}`, { ...fake.docs.get(`crm_vendor_payments/${id}`), status: 'approved' })

describe('vendorPaymentRequest', () => {
  it('stores a requested payment and asks for a vendor-payment approval', async () => {
    const out = await request()
    expect(out.amountPaise).toBe(110_000)
    expect(fake.docs.get(`crm_vendor_payments/${out.id}`)).toMatchObject({ vendorId: 'V1', status: 'requested', allocations: [{ billId: 'B1', amountPaise: 60_000 }, { billId: 'B2', amountPaise: 50_000 }], projectId: 'regal' })
    expect(submitServerApproval).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ type: 'vendor-payment', subjectId: out.id, amount: 110_000 }))
  })
  it('refuses other roles, another vendor, over-outstanding, duplicates and non-open bills', async () => {
    await expect(call(vendorPaymentRequest, 'exe@x.com', { vendorId: 'V1', allocations: [{ billId: 'B1', amount: 1 }] })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(request([{ billId: 'OTHER', amount: 1 }])).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(request([{ billId: 'B1', amount: 1001 }])).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(request([{ billId: 'B1', amount: 1 }, { billId: 'B1', amount: 1 }])).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(request([])).rejects.toMatchObject({ code: 'invalid-argument' })
    fake.docs.set('crm_bills/B3', bill(100, { status: 'pending-approval' }))
    await expect(request([{ billId: 'B3', amount: 1 }])).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(payments()).toHaveLength(0)
  })
  it('holds the amount: a second request cannot take the same money', async () => {
    await request([{ billId: 'B1', amount: 700 }])
    await expect(request([{ billId: 'B1', amount: 400 }])).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(request([{ billId: 'B1', amount: 300 }])).resolves.toHaveProperty('id')
  })
})

describe('vendorPaymentRecord', () => {
  const record = (id: string, extra: Record<string, unknown> = {}) => call(vendorPaymentRecord, 'acc@x.com', { id, mode: 'NEFT', reference: 'UTR1', paidOn: '2026-12-10', ...extra })
  it('refuses until approved, then numbers it and settles the bills', async () => {
    const { id } = await request()
    await expect(record(id)).rejects.toMatchObject({ code: 'failed-precondition' })
    approve(id)
    const out = await record(id)
    expect(out.number).toMatch(/PAYMENT/)
    expect(fake.docs.get(`crm_vendor_payments/${id}`)).toMatchObject({ status: 'paid', number: out.number, mode: 'NEFT', reference: 'UTR1', reconciled: false, reconciledLineId: null, entityId: 'sterlitee-developers-llp', amountPaise: 110_000 })
    expect(fake.docs.get('crm_bills/B1')).toMatchObject({ paidPaise: 60_000, status: 'part-paid' })
    expect(fake.docs.get('crm_bills/B2')).toMatchObject({ paidPaise: 50_000, status: 'paid' })
    await expect(record(id)).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it('checks mode, reference (cash needs none), date and bank account', async () => {
    const { id } = await request(); approve(id)
    await expect(record(id, { mode: 'Barter' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(record(id, { reference: '' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(record(id, { paidOn: '2099-01-01' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(record(id, { paidOn: '2026-02-30' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(record(id, { bankAccountId: 'nope' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(record(id, { mode: 'Cash', reference: '' })).resolves.toHaveProperty('number')
  })
  it('refuses when a bill changed since the request', async () => {
    const { id } = await request(); approve(id)
    fake.docs.set('crm_bills/B1', bill(100_000, { status: 'cancelled' }))
    await expect(record(id)).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(fake.docs.get(`crm_vendor_payments/${id}`)?.status).toBe('approved')
  })
})

describe('vendorPaymentReverse', () => {
  it('needs a reason, writes a mirror entry and reopens the bills', async () => {
    const { id } = await request(); approve(id)
    await call(vendorPaymentRecord, 'acc@x.com', { id, mode: 'NEFT', reference: 'UTR1', paidOn: '2026-12-10' })
    fake.docs.set(`crm_vendor_payments/${id}`, { ...fake.docs.get(`crm_vendor_payments/${id}`), reconciled: true, reconciledLineId: 'L1' }) // matched by bank import
    await expect(call(vendorPaymentReverse, 'acc@x.com', { id })).rejects.toMatchObject({ code: 'invalid-argument' })
    const out = await call(vendorPaymentReverse, 'acc@x.com', { id, reason: 'bounced' })
    expect(fake.docs.get(`crm_vendor_payments/${id}`)).toMatchObject({ status: 'reversed', reversalId: out.reversalId, reconciled: true, reconciledLineId: 'L1' })
    expect(fake.docs.get(`crm_vendor_payments/${out.reversalId}`)).toMatchObject({ reversalOf: id, amountPaise: -110_000, status: 'reversed', reason: 'bounced' })
    expect(fake.docs.get('crm_bills/B1')).toMatchObject({ paidPaise: 0, status: 'open' })
    expect(fake.docs.get('crm_bills/B2')).toMatchObject({ paidPaise: 0, status: 'open' })
    await expect(call(vendorPaymentReverse, 'acc@x.com', { id, reason: 'again' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it('refuses an unpaid payment', async () => {
    const { id } = await request()
    await expect(call(vendorPaymentReverse, 'acc@x.com', { id, reason: 'x' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
})

import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from '../collection.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../collection.testutil')).firestoreMock)
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const { refundRequest, refundRecord } = await import('./refunds')
const { crmApprovalDecide } = await import('../crmApprovals')
type Fn = (r: unknown) => Promise<any>
const as = (email: string, data: unknown) => ({ auth: { token: { email, email_verified: true } }, data })
const request = (email: string, data: unknown) => (refundRequest as unknown as Fn)(as(email, { bookingId: 'B1', stageKey: 'booked', reason: 'Customer withdrew', ...(data as object) }))
const record = (email: string, data: unknown) => (refundRecord as unknown as Fn)(as(email, { mode: 'NEFT', paidOn: '2026-12-10', reference: 'UTR9', ...(data as object) }))
const approve = (id: string) => (crmApprovalDecide as unknown as Fn)(as('adm@x.com', { id, decision: 'approve' }))
const row = (path: string) => fake.docs.get(path) as Record<string, any>
const refunds = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('crm_refunds/'))

beforeEach(() => {
  fake.reset()
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('allowlist/exe@x.com', { role: 'executive' })
  fake.docs.set('shared_documents/crm_settings', { doc: { finance: { refund: { kind: 'by-stage', byStage: [{ stageKey: 'booked', chargeBp: 1000 }, { stageKey: 'agreement', chargeBp: 2500 }] } } } })
  fake.docs.set('crm_bookings/B1', { status: 'cancelled', customerId: 'C1', unitId: 'U1', projectId: 'regal', agreedValuePaise: 100000000 })
  fake.docs.set('crm_receipts/R1', { bookingId: 'B1', amountPaise: 1000000, mode: 'Cash', status: 'active' })
  fake.docs.set('crm_receipts/R2', { bookingId: 'B1', amountPaise: 500000, mode: 'TDS (26QB)', status: 'active' })
  fake.docs.set('crm_receipts/R3', { bookingId: 'B1', amountPaise: 300000, mode: 'Cash', status: 'cancelled' })
  fake.docs.set('crm_receipts/R3x', { bookingId: 'B1', amountPaise: -300000, mode: 'Cash', status: 'cancelled', reversalOf: 'R3' })
})

describe('refundRequest', () => {
  it('quotes from receipts (no TDS, no cancelled) and opens an approval', async () => {
    const made = await request('acc@x.com', {})
    expect(row(`crm_refunds/${made.id}`)).toMatchObject({
      status: 'requested', bookingId: 'B1', unitId: 'U1', projectId: 'regal', entityId: 'sterlitee-developers-llp', stageKey: 'booked', amountPaise: 900000, forfeitPaise: 100000,
      quote: { receivedPaise: 1000000, tdsPaise: 500000, chargePaise: 100000, refundablePaise: 900000 }, reconciled: false, reconciledLineId: null, approvalId: made.approvalId,
    })
    expect(row(`approvals/${made.approvalId}`)).toMatchObject({ type: 'refund', subjectId: made.id, amount: 900000, status: 'pending' })
  })
  it('uses the stage chosen and takes a lower amount', async () => {
    const made = await request('adm@x.com', { stageKey: 'agreement', amount: 1000 })
    expect(row(`crm_refunds/${made.id}`)).toMatchObject({ amountPaise: 100000, forfeitPaise: 250000 })
    await expect(request('adm@x.com', { stageKey: 'agreement', amount: 1000 })).rejects.toThrow('open refund')
  })
  it('refuses a live booking, an unknown stage, an inherited key, too much and a wrong role', async () => {
    await expect(request('exe@x.com', {})).rejects.toThrow('Not permitted')
    await expect(request('acc@x.com', { stageKey: 'nope' })).rejects.toThrow('no refund rule')
    await expect(request('acc@x.com', { stageKey: 'constructor' })).rejects.toThrow('no refund rule')
    await expect(request('acc@x.com', { amount: 9001 })).rejects.toThrow('more than the refundable')
    await expect(request('acc@x.com', { reason: '' })).rejects.toThrow('reason')
    fake.docs.set('crm_bookings/B1', { ...row('crm_bookings/B1'), status: 'confirmed' })
    await expect(request('acc@x.com', {})).rejects.toThrow('cancelled booking')
    expect(refunds()).toHaveLength(0)
  })
  it('a rejected refund changes nothing and a new one may be asked for', async () => {
    const made = await request('acc@x.com', {})
    await (crmApprovalDecide as unknown as Fn)(as('adm@x.com', { id: made.approvalId, decision: 'reject', note: 'no' }))
    expect(row(`crm_refunds/${made.id}`).status).toBe('rejected')
    expect(row('crm_receipts/R1')).toMatchObject({ amountPaise: 1000000, status: 'active' })
    const again = await request('acc@x.com', {})
    expect(again.id).not.toBe(made.id)
    expect(row(`crm_refunds/${again.id}`).quote.refundedPaise).toBe(0)
  })
  it('refunded money is held back from the next quote', async () => {
    const made = await request('acc@x.com', { amount: 4000 })
    await approve(made.approvalId)
    await expect(request('acc@x.com', {})).rejects.toThrow('open refund')
    await record('acc@x.com', { refundId: made.id })
    const again = await request('acc@x.com', {})
    expect(row(`crm_refunds/${again.id}`)).toMatchObject({ amountPaise: 500000, quote: { refundedPaise: 400000 } })
  })
})

describe('refundRecord', () => {
  const approved = async () => {
    const made = await request('acc@x.com', {})
    await approve(made.approvalId)
    return made.id as string
  }
  it('pays an approved refund once, with a number from the refund series', async () => {
    const id = await approved()
    const done = await record('acc@x.com', { refundId: id })
    expect(done.number).toMatch(/REFUND/)
    expect(row(`crm_refunds/${id}`)).toMatchObject({ status: 'paid', mode: 'NEFT', reference: 'UTR9', paidOn: '2026-12-10', paidBy: 'acc@x.com', forfeitPaise: 100000, reconciled: false, reconciledLineId: null })
    await expect(record('acc@x.com', { refundId: id })).rejects.toThrow('already paid')
  })
  it('refuses an unapproved refund, a bad mode or date, and a wrong role', async () => {
    const made = await request('acc@x.com', {})
    await expect(record('acc@x.com', { refundId: made.id })).rejects.toThrow('not approved')
    await approve(made.approvalId)
    await expect(record('acc@x.com', { refundId: made.id, mode: 'Nope' })).rejects.toThrow('payment mode')
    await expect(record('acc@x.com', { refundId: made.id, paidOn: '2099-01-01' })).rejects.toThrow('future')
    await expect(record('acc@x.com', { refundId: made.id, paidOn: '' })).rejects.toThrow('Date')
    await expect(record('exe@x.com', { refundId: made.id })).rejects.toThrow('Not permitted')
    await expect(record('acc@x.com', { refundId: 'nope' })).rejects.toThrow('not found')
  })
  it('recomputes what is refundable at payment time', async () => {
    const id = await approved()
    fake.docs.set('crm_receipts/R1', { ...row('crm_receipts/R1'), amountPaise: 400000 })
    await expect(record('acc@x.com', { refundId: id })).rejects.toThrow('refundable amount has changed')
    expect(row(`crm_refunds/${id}`).status).toBe('approved')
  })
})

import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from './collection.testutil'

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('./collection.testutil')).firestoreMock)
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const { crmApprovalSubmit, crmApprovalDecide, submitServerApproval } = await import('./crmApprovals')
type Fn = (r: unknown) => Promise<any>
const as = (email: string, data: unknown) => ({ auth: { token: { email, email_verified: true } }, data })
const submit = (email: string, data: unknown) => (crmApprovalSubmit as unknown as Fn)(as(email, data))
const decide = (email: string, data: unknown) => (crmApprovalDecide as unknown as Fn)(as(email, data))
const row = (path: string) => fake.docs.get(path) as Record<string, any>
const request = (type: string, subjectId: string, amount: number) => submitServerApproval(fake.db, { type: type as never, subjectId, amount, requestedBy: 'exec@x.com', summary: 'Please' })

const MONEY = [['vendor-payment', 'crm_vendor_payments/V1'], ['refund', 'crm_refunds/R1'], ['commission-payout', 'crm_commission_payouts/K1'], ['over-budget', 'crm_bills/B1']] as const

beforeEach(() => {
  fake.reset()
  for (const [email, role] of [['exec@x.com', 'executive'], ['boss@x.com', 'admin'], ['acct@x.com', 'accounts'], ['mgr@x.com', 'manager']]) fake.docs.set(`allowlist/${email}`, { role })
  fake.docs.set('crm_vendor_payments/V1', { status: 'requested', amountPaise: 1 })
  fake.docs.set('crm_refunds/R1', { status: 'requested' })
  fake.docs.set('crm_commission_payouts/K1', { status: 'requested' })
  fake.docs.set('crm_bills/B1', { status: 'pending-approval' })
})

describe('only the server raises money approvals', () => {
  it('the browser callable refuses every finance type for every role, and writes nothing', async () => {
    for (const email of ['exec@x.com', 'acct@x.com', 'mgr@x.com', 'boss@x.com']) {
      for (const [type, path] of MONEY) {
        await expect(submit(email, { type, subjectId: path.split('/')[1], amount: 100 })).rejects.toMatchObject({ code: 'permission-denied' })
      }
    }
    expect([...fake.docs.keys()].filter(path => path.startsWith('approvals/'))).toHaveLength(0)
  })
  it('near-miss type names are unknown, not a back door', async () => {
    for (const type of [' refund', 'Refund', 'REFUND', 'vendor_payment', 'over-budget ', '__proto__', 'constructor', ['refund'], null]) {
      await expect(submit('boss@x.com', { type, subjectId: 'R1', amount: 1 })).rejects.toMatchObject({ code: 'invalid-argument' })
    }
  })
})

describe('reduce is refused on money types', () => {
  it.each(MONEY)('%s: reduce (lower or higher) leaves the approval and subject untouched', async (type, path) => {
    const { id } = await request(type, path.split('/')[1], 5000000)
    const before = structuredClone(row(`approvals/${id}`))
    const approver = type === 'commission-payout' ? 'mgr@x.com' : type === 'vendor-payment' ? 'acct@x.com' : 'boss@x.com'
    await expect(decide(approver, { id, decision: 'reduce', amount: 1 })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(decide('boss@x.com', { id, decision: 'reduce', amount: 4999999 })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(row(`approvals/${id}`)).toEqual(before)
    expect(row(path).status).not.toBe('approved')
  })
})

describe('deciding twice', () => {
  it('a second approve after the final one is refused and the subject keeps the first stamp', async () => {
    const { id } = await request('refund', 'R1', 100)
    await decide('boss@x.com', { id, decision: 'approve' })
    const stamped = structuredClone(row('crm_refunds/R1'))
    await expect(decide('boss@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(decide('boss@x.com', { id, decision: 'reject' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(row('crm_refunds/R1')).toEqual(stamped)
    expect(row(`approvals/${id}`).status).toBe('approved')
  })
  it('a second reject is refused; a rejected request cannot be approved afterwards', async () => {
    const { id } = await request('vendor-payment', 'V1', 100)
    await decide('acct@x.com', { id, decision: 'reject', note: 'no' })
    await expect(decide('acct@x.com', { id, decision: 'reject' })).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(decide('boss@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(row('crm_vendor_payments/V1').status).toBe('rejected')
    expect(row(`approvals/${id}`).log.filter((entry: any) => entry.action === 'reject')).toHaveLength(1)
  })
  it('the requester cannot approve their own money request (no self-approve by default)', async () => {
    fake.docs.set('allowlist/exec@x.com', { role: 'accounts' })
    const { id } = await request('vendor-payment', 'V1', 100)
    await expect(decide('exec@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(row('crm_vendor_payments/V1').status).toBe('requested')
  })
})

describe('vendor-payment band boundary (paise)', () => {
  it('exactly 10000000 paise needs accounts only; accounts approving flips the subject', async () => {
    const { id } = await request('vendor-payment', 'V1', 10000000)
    expect(row(`approvals/${id}`).steps.map((step: any) => step.approver.role)).toEqual(['accounts'])
    await decide('acct@x.com', { id, decision: 'approve' })
    expect(row('crm_vendor_payments/V1')).toMatchObject({ status: 'approved', approvedBy: 'acct@x.com', approvalId: id })
  })
  it('10000001 paise needs accounts then admin; after accounts only, the subject is still requested', async () => {
    const { id } = await request('vendor-payment', 'V1', 10000001)
    expect(row(`approvals/${id}`).steps.map((step: any) => step.approver.role)).toEqual(['accounts', 'admin'])
    await decide('acct@x.com', { id, decision: 'approve' })
    expect(row('crm_vendor_payments/V1').status).toBe('requested')
    expect(row(`approvals/${id}`)).toMatchObject({ status: 'pending', approverRoles: ['admin'] })
    await expect(decide('acct@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
    await decide('boss@x.com', { id, decision: 'approve' })
    expect(row('crm_vendor_payments/V1')).toMatchObject({ status: 'approved', approvedBy: 'boss@x.com' })
  })
  it('zero paise falls in the first band', async () => {
    const { id } = await request('vendor-payment', 'V1', 0)
    expect(row(`approvals/${id}`).approverRoles).toEqual(['accounts'])
  })
  it('the admin-edited band moves the boundary', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { approvals: { chains: { 'vendor-payment': [{ upTo: 500, steps: [{ kind: 'role', role: 'accounts' }] }, { upTo: null, steps: [{ kind: 'role', role: 'admin' }] }] } } } })
    expect(row(`approvals/${(await request('vendor-payment', 'V1', 500)).id}`).approverRoles).toEqual(['accounts'])
    fake.docs.set('crm_vendor_payments/V2', { status: 'requested' })
    expect(row(`approvals/${(await request('vendor-payment', 'V2', 501)).id}`).approverRoles).toEqual(['admin'])
  })
})

describe('a subject that is already settled', () => {
  it.each(['approved', 'paid', 'reversed', 'cancelled'])('approve on a %s refund is refused, the approval stays pending, the subject is unchanged', async status => {
    const { id } = await request('refund', 'R1', 100)
    fake.docs.set('crm_refunds/R1', { status, approvedBy: 'earlier@x.com' })
    await expect(decide('boss@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(row('crm_refunds/R1')).toEqual({ status, approvedBy: 'earlier@x.com' })
    expect(row(`approvals/${id}`).status).toBe('pending')
  })
  it('a missing subject at decide time is refused, not created', async () => {
    const { id } = await request('commission-payout', 'K1', 100)
    fake.docs.delete('crm_commission_payouts/K1')
    await decide('mgr@x.com', { id, decision: 'approve' })
    await expect(decide('acct@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'not-found' })
    expect(fake.docs.has('crm_commission_payouts/K1')).toBe(false)
  })
  // A payout or bill can be cancelled while its approval is pending (releasePayout, billCancel). A later reject must not
  // overwrite that terminal state.
  it.each([['commission-payout', 'crm_commission_payouts/K1'], ['over-budget', 'crm_bills/B1']] as const)('reject on a %s cancelled meanwhile keeps it cancelled', async (type, path) => {
    const { id } = await request(type, path.split('/')[1], 100)
    fake.docs.set(path, { status: 'cancelled', cancelReason: 'withdrawn' })
    const approver = type === 'commission-payout' ? 'mgr@x.com' : 'boss@x.com'
    await decide(approver, { id, decision: 'reject', note: 'no' })
    expect(row(path).status).toBe('cancelled')
  })
})

describe('over-budget approval', () => {
  it('reopens the bill to open (so it can be paid), stamped with the approval', async () => {
    const { id } = await request('over-budget', 'B1', 100)
    await decide('boss@x.com', { id, decision: 'approve' })
    expect(row('crm_bills/B1')).toMatchObject({ status: 'open', approvedBy: 'boss@x.com', approvalId: id })
  })
  it.each(['open', 'part-paid', 'paid'])('a bill already %s is not touched again', async status => {
    const { id } = await request('over-budget', 'B1', 100)
    fake.docs.set('crm_bills/B1', { status })
    await expect(decide('boss@x.com', { id, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(row('crm_bills/B1')).toEqual({ status })
  })
})

describe('approval only flips status', () => {
  it('approving a vendor payment never writes paid, a number or touches other collections', async () => {
    fake.docs.set('crm_bills/B9', { status: 'open', paidPaise: 0 })
    const before = new Map([...fake.docs.entries()].map(([path, data]) => [path, structuredClone(data)]))
    const { id } = await request('vendor-payment', 'V1', 100)
    await decide('acct@x.com', { id, decision: 'approve' })
    expect(row('crm_vendor_payments/V1').status).toBe('approved')
    expect(row('crm_vendor_payments/V1').number).toBeUndefined()
    expect(row('crm_bills/B9')).toEqual(before.get('crm_bills/B9'))
    for (const path of before.keys()) expect(fake.docs.has(path)).toBe(true)
  })
})

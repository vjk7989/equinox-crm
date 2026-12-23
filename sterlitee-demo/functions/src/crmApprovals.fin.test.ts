import { beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => {
  type Data = Record<string, any>
  const docs = new Map<string, Data>()
  const state = { n: 0 }
  const snap = (path: string): any => ({ ref: ref(path), exists: docs.has(path), id: path.split('/').pop(), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  const ref = (path: string) => ({ path, id: path.split('/').pop(), get: async () => snap(path) })
  const db = {
    doc: ref,
    collection: (col: string) => ({ col, doc: () => ref(`${col}/auto${++state.n}`), where: (field: string, _op: string, value: unknown) => ({ query: { col, field, value } }) }),
    runTransaction: async (fn: (t: unknown) => Promise<unknown>) => {
      const ops: { kind: 'set' | 'update'; path: string; data: Data }[] = []
      const tx = {
        get: async (target: any) => {
          if (target.query || target.col) {
            const q = target.query ?? target
            const paths = [...docs.keys()].filter(p => p.startsWith(`${q.col}/`) && (!target.query || docs.get(p)![q.field] === q.value))
            return { docs: paths.map(p => snap(p)) }
          }
          return snap(target.path)
        },
        set: (r: { path: string }, data: Data) => ops.push({ kind: 'set', path: r.path, data }),
        update: (r: { path: string }, data: Data) => ops.push({ kind: 'update', path: r.path, data }),
      }
      const result = await fn(tx)
      for (const op of ops) {
        if (op.kind === 'update' && !docs.has(op.path)) throw new Error(`update on missing ${op.path}`)
        docs.set(op.path, { ...(op.kind === 'update' ? docs.get(op.path) : {}), ...structuredClone(op.data) })
      }
      return result
    },
  }
  return { docs, db, state }
})

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts', delete: () => '__delete' } }))
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const { crmApprovalSubmit, crmApprovalDecide, submitServerApproval } = await import('./crmApprovals')
const { APPROVAL_TYPES, DEFAULT_APPROVALS, buildSteps } = await import('./crm/approvalsLib')
type Fn = (r: unknown) => Promise<any>
const as = (email: string, data: unknown) => ({ auth: { token: { email, email_verified: true } }, data })
const submit = (email: string, data: unknown) => (crmApprovalSubmit as unknown as Fn)(as(email, data))
const decide = (email: string, data: unknown) => (crmApprovalDecide as unknown as Fn)(as(email, data))
const row = (path: string) => fake.docs.get(path) as Record<string, any>

const request = (type: string, subjectId: string, amount: number) => submitServerApproval(fake.db as never, { type: type as never, subjectId, amount, requestedBy: 'exec@x.com', summary: 'Please' })
const roles = (type: string, amount: number) => buildSteps(type as never, amount, DEFAULT_APPROVALS, { email: 'exec@x.com' }).map(step => (step.approver as { role: string }).role)

beforeEach(() => {
  fake.docs.clear()
  fake.state.n = 0
  for (const [email, role] of [['exec@x.com', 'executive'], ['boss@x.com', 'admin'], ['acct@x.com', 'accounts'], ['mgr@x.com', 'manager']]) fake.docs.set(`allowlist/${email}`, { role })
  fake.docs.set('crm_vendor_payments/V1', { status: 'requested' })
  fake.docs.set('crm_refunds/R1', { status: 'requested' })
  fake.docs.set('crm_commission_payouts/K1', { status: 'requested' })
  fake.docs.set('crm_bills/B1', { status: 'pending-approval' })
})

describe('finance approval types', () => {
  it('are registered with the default chains', () => {
    for (const type of ['vendor-payment', 'refund', 'commission-payout', 'over-budget']) expect(APPROVAL_TYPES).toContain(type)
    expect(roles('vendor-payment', 10000000)).toEqual(['accounts'])
    expect(roles('vendor-payment', 10000001)).toEqual(['accounts', 'admin'])
    expect(roles('refund', 5)).toEqual(['admin'])
    expect(roles('commission-payout', 5)).toEqual(['manager', 'accounts'])
    expect(roles('over-budget', 5)).toEqual(['admin'])
  })

  it('the browser callable refuses them', async () => {
    for (const type of ['vendor-payment', 'refund', 'commission-payout', 'over-budget']) {
      await expect(submit('exec@x.com', { type, subjectId: 'V1', amount: 1 })).rejects.toMatchObject({ code: 'permission-denied' })
    }
  })

  it('refuses a missing subject', async () => {
    await expect(request('refund', 'nope', 100)).rejects.toMatchObject({ code: 'not-found' })
  })

  it('refuses reduce', async () => {
    const { id } = await request('refund', 'R1', 500000)
    await expect(decide('boss@x.com', { id: id, decision: 'reduce', amount: 1 })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(row('crm_refunds/R1').status).toBe('requested')
  })

  it('approve runs the chain, then flips the subject', async () => {
    const { id } = await request('commission-payout', 'K1', 250000)
    expect(row(`approvals/${id}`)).toMatchObject({ status: 'pending', amount: 250000, approverRoles: ['manager'] })
    await decide('mgr@x.com', { id: id, decision: 'approve' })
    expect(row('crm_commission_payouts/K1').status).toBe('requested')
    await decide('acct@x.com', { id: id, decision: 'approve' })
    expect(row('crm_commission_payouts/K1')).toMatchObject({ status: 'approved', approvedBy: 'acct@x.com', approvalId: id })
    expect(row('crm_commission_payouts/K1').approvedAt).toBeDefined()
  })

  it('reject marks the subject rejected', async () => {
    const { id } = await request('vendor-payment', 'V1', 20000000)
    await decide('acct@x.com', { id: id, decision: 'approve' })
    await decide('boss@x.com', { id: id, decision: 'reject', note: 'no' })
    expect(row('crm_vendor_payments/V1')).toMatchObject({ status: 'rejected', approvalId: id })
  })

  it('over-budget approves the bill and refund approves the refund', async () => {
    const over = await request('over-budget', 'B1', 100)
    await decide('boss@x.com', { id: over.id, decision: 'approve' })
    expect(row('crm_bills/B1')).toMatchObject({ status: 'open', approvedBy: 'boss@x.com', approvalId: over.id })
    expect(row('crm_bills/B1').approvedAt).toBeDefined()
    const refund = await request('refund', 'R1', 100)
    await decide('boss@x.com', { id: refund.id, decision: 'approve' })
    expect(row('crm_refunds/R1')).toMatchObject({ status: 'approved', approvedBy: 'boss@x.com' })
  })

  it('does not touch a subject that is already settled', async () => {
    const { id } = await request('refund', 'R1', 100)
    fake.docs.set('crm_refunds/R1', { status: 'paid' })
    await expect(decide('boss@x.com', { id: id, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(row('crm_refunds/R1').status).toBe('paid')
  })
})

describe('receipt cancel reverses advance applications', () => {
  beforeEach(() => {
    fake.docs.set('crm_receipts/R9', { number: 'RC-9', bookingId: 'B9', status: 'active', amountPaise: 15000, advancePaise: 5000, advanceLeftPaise: 2000, trackSplit: { ats: 10000, atb: 0, none: 0 }, allocations: [{ rowId: 'P1', amountPaise: 10000 }] })
    fake.docs.set('crm_receipts/R9/applications/A1', { allocations: [{ rowId: 'P2', amountPaise: 3000 }], amountPaise: 3000, status: 'active' })
    fake.docs.set('crm_receipts/R9/applications/A0', { allocations: [{ rowId: 'P3', amountPaise: 500 }], amountPaise: 500, status: 'reversed' })
    fake.docs.set('crm_payments/P1', { amount: 100, paid: 100, paidPaise: 10000, status: 'Paid', due: '2027-12-01' })
    fake.docs.set('crm_payments/P2', { amount: 30, paid: 30, paidPaise: 3000, status: 'Paid', due: '2027-12-01' })
    fake.docs.set('crm_payments/P3', { amount: 5, paid: 0, paidPaise: 0, status: 'Due', due: '2027-12-01' })
  })

  it('puts the applied rows back, keeps the history and writes a reversal', async () => {
    const { id } = await submitServerApproval(fake.db as never, { type: 'receipt-cancel', subjectId: 'R9', amount: 15000, requestedBy: 'exec@x.com', summary: 'wrong' })
    await decide('boss@x.com', { id, decision: 'approve' })
    expect(row('crm_payments/P1')).toMatchObject({ paidPaise: 0, status: 'Due' })
    expect(row('crm_payments/P2')).toMatchObject({ paidPaise: 0, status: 'Due' })
    expect(row('crm_payments/P3').paidPaise).toBe(0)
    expect(row('crm_receipts/R9')).toMatchObject({ status: 'cancelled', advanceLeftPaise: 0 })
    expect(row('crm_receipts/R9/applications/A1')).toMatchObject({ status: 'reversed', reversedBy: 'boss@x.com' })
    expect(row('crm_receipts/R9/applications/A0').status).toBe('reversed')
    const entries = [...fake.docs.entries()].filter(([path]) => path.startsWith('crm_receipts/R9/applications/auto')).map(([, data]) => data)
    expect(entries).toEqual([expect.objectContaining({ status: 'reversal', reversalOf: 'A1', amountPaise: -3000, allocations: [{ rowId: 'P2', amountPaise: -3000 }] })])
    const reversal = [...fake.docs.entries()].find(([, data]) => data.reversalOf === 'R9')![1]
    expect(reversal).toMatchObject({ amountPaise: -15000, advanceLeftPaise: 0, trackSplit: { ats: -10000, atb: -0, none: -0 }, status: 'cancelled' })
  })
})

describe('over-budget rejection', () => {
  it('rejects the bill', async () => {
    const { id } = await request('over-budget', 'B1', 100)
    await decide('boss@x.com', { id, decision: 'reject', note: 'no' })
    expect(row('crm_bills/B1')).toMatchObject({ status: 'rejected', approvalId: id })
  })

  it('a row priced before GST gets back only its taxable part', async () => {
    fake.docs.set('crm_receipts/R8', { number: 'RC-8', bookingId: 'B9', status: 'active', amountPaise: 10500, advancePaise: 0, allocations: [{ rowId: 'P8', amountPaise: 10500, taxablePaise: 10000 }], tax: { taxable: 10000, cgst: 250, sgst: 250, igst: 0, byRow: [] } })
    fake.docs.set('crm_payments/P8', { amount: 100, paid: 100, paidPaise: 10000, status: 'Paid', due: '2027-12-01' })
    const { id } = await submitServerApproval(fake.db as never, { type: 'receipt-cancel', subjectId: 'R8', amount: 10500, requestedBy: 'exec@x.com', summary: 'wrong' })
    await decide('boss@x.com', { id, decision: 'approve' })
    expect(row('crm_payments/P8')).toMatchObject({ paidPaise: 0, status: 'Due' })
    const reversal = [...fake.docs.entries()].find(([, data]) => data.reversalOf === 'R8')![1]
    expect(reversal.allocations).toEqual([{ rowId: 'P8', amountPaise: -10500, taxablePaise: -10000 }])
    expect(reversal.tax).toMatchObject({ taxable: -10000, cgst: -250, sgst: -250 })
  })
})

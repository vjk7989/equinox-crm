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

const { billCreate, billCancel } = await import('./bills')
type Fn = (r: unknown) => Promise<any>
const call = (fn: unknown, email: string, data: unknown) => (fn as Fn)({ auth: { token: { email, email_verified: true } }, data })
const bills = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('crm_bills/'))
const notifications = () => [...fake.docs.keys()].filter(path => path.startsWith('notifications/'))
const bill = { projectId: 'regal', vendorId: 'V1', vendorBillNo: 'INV-1', billDate: '2026-12-01', departmentId: 'Construction', headId: 'Materials', taxable: 10000, gstRateBp: 1800 }
const settings = (budget: Record<string, unknown> = {}) => fake.docs.set('shared_documents/crm_settings', { doc: { finance: { budget: { period: 'month', overBudget: 'flag', notify: ['accounts'], ...budget } } } })
const budget = { entityId: 'sterlitee-developers-llp', projectId: 'regal', departmentId: 'Construction', headId: 'Materials', periodKey: '2026-12', amountPaise: 1_000_000 }

beforeEach(() => {
  fake.reset()
  submitServerApproval.mockClear()
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('allowlist/exe@x.com', { role: 'executive' })
  fake.docs.set('crm_vendors/V1', { name: 'Shree', state: 'Karnataka', termsDays: 30, payeeKind: 'company', archived: false })
  fake.docs.set('crm_vendors/V2', { name: 'Other', state: 'Karnataka', termsDays: 30, payeeKind: 'company', archived: false })
  settings()
})
afterEach(() => { vi.useRealTimers() })

describe('duplicate vendor bill number', () => {
  it('differs only in case or surrounding whitespace: refused', async () => {
    await call(billCreate, 'adm@x.com', bill)
    for (const vendorBillNo of ['inv-1', 'Inv-1', '  INV-1', 'INV-1\t', ' iNv-1 ']) await expect(call(billCreate, 'adm@x.com', { ...bill, vendorBillNo })).rejects.toMatchObject({ code: 'already-exists' })
    expect(bills()).toHaveLength(1)
  })
  it('a stored number with whitespace still blocks the clean one', async () => {
    fake.docs.set('crm_bills/OLD', { vendorId: 'V1', vendorBillNo: ' INV-1 ', status: 'open', billDate: '2026-11-01', taxablePaise: 1 })
    await expect(call(billCreate, 'adm@x.com', bill)).rejects.toMatchObject({ code: 'already-exists' })
  })
  it('the same number from another vendor is fine', async () => {
    await call(billCreate, 'adm@x.com', bill)
    await expect(call(billCreate, 'adm@x.com', { ...bill, vendorId: 'V2' })).resolves.toHaveProperty('id')
  })
  it('two simultaneous creates of the same number store only one bill', async () => {
    const results = await Promise.allSettled([call(billCreate, 'adm@x.com', bill), call(billCreate, 'adm@x.com', { ...bill, vendorBillNo: 'inv-1' })])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(bills()).toHaveLength(1)
  })
})

describe('vendor and dates', () => {
  it('an archived vendor gets no bill', async () => {
    fake.docs.set('crm_vendors/V1', { name: 'Shree', state: 'Karnataka', termsDays: 30, archived: true })
    await expect(call(billCreate, 'acc@x.com', bill)).rejects.toThrow(/archived/)
    expect(bills()).toHaveLength(0)
  })
  it('a missing vendor id is not-found', async () => {
    await expect(call(billCreate, 'acc@x.com', { ...bill, vendorId: '' })).rejects.toMatchObject({ code: 'not-found' })
  })
  it('bill date is checked against today in IST, both sides of midnight', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-21T18:00:00Z')) // 23:30 IST on the 21st
    await expect(call(billCreate, 'adm@x.com', { ...bill, billDate: '2026-12-22' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(billCreate, 'adm@x.com', { ...bill, vendorBillNo: 'INV-T', billDate: '2026-12-21' })).resolves.toHaveProperty('id')
    vi.setSystemTime(new Date('2026-12-21T18:31:00Z')) // 00:01 IST on the 22nd
    await expect(call(billCreate, 'adm@x.com', { ...bill, vendorBillNo: 'INV-N', billDate: '2026-12-22' })).resolves.toHaveProperty('id')
    await expect(call(billCreate, 'adm@x.com', { ...bill, vendorBillNo: 'INV-F', billDate: '2026-12-23' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('a malformed bill date is refused', async () => {
    for (const billDate of ['2026-02-30', '2026-13-01', '01/12/2026', '', undefined]) await expect(call(billCreate, 'adm@x.com', { ...bill, billDate })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(bills()).toHaveLength(0)
  })
  it('a zero, negative or three-decimal amount is refused', async () => {
    for (const taxable of [0, -1, '10.001', 'abc']) await expect(call(billCreate, 'adm@x.com', { ...bill, taxable })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(bills()).toHaveLength(0)
  })
})

describe('over budget by exactly 1 paisa', () => {
  // Budget 10,000.00; existing bills count toward it; the new bill lands exactly on it, or 1 paisa over.
  beforeEach(() => fake.docs.set('crm_budgets/b1', budget))
  it('flag: exactly on budget is fine, 1 paisa over flags and notifies', async () => {
    const exact = await call(billCreate, 'adm@x.com', { ...bill, taxable: '10000.00' })
    expect(exact.overBudget).toBeNull()
    expect(notifications()).toHaveLength(0)
    await call(billCancel, 'adm@x.com', { id: exact.id, reason: 'redo' })
    const over = await call(billCreate, 'adm@x.com', { ...bill, vendorBillNo: 'INV-2', taxable: '10000.01' })
    expect(over).toMatchObject({ status: 'open', overBudget: { mode: 'flag', budgetPaise: 1_000_000, afterPaise: 1_000_001, periodKey: '2026-12' } })
    expect(notifications()).toEqual([`notifications/over-budget-${over.id}-acc@x.com`])
  })
  it('approval: exactly on budget stays open, 1 paisa over goes to approval', async () => {
    settings({ overBudget: 'approval' })
    fake.docs.set('crm_bills/EARLIER', { ...budget, vendorId: 'V2', vendorBillNo: 'X', billDate: '2026-12-02', taxablePaise: 400_000, status: 'open' })
    const exact = await call(billCreate, 'adm@x.com', { ...bill, taxable: 6000 })
    expect(exact).toMatchObject({ status: 'open', overBudget: null })
    expect(submitServerApproval).not.toHaveBeenCalled()
    const over = await call(billCreate, 'adm@x.com', { ...bill, vendorBillNo: 'INV-2', taxable: '0.01' })
    expect(over).toMatchObject({ status: 'pending-approval', overBudget: { mode: 'approval', afterPaise: 1_000_001 } })
    expect(fake.docs.get(`crm_bills/${over.id}`)?.status).toBe('pending-approval')
    expect(submitServerApproval).toHaveBeenCalledTimes(1)
    expect(submitServerApproval).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ type: 'over-budget', subjectId: over.id, amount: 1 }))
  })
  it('block: exactly on budget is booked, 1 paisa over is refused and nothing is stored', async () => {
    settings({ overBudget: 'block' })
    await expect(call(billCreate, 'adm@x.com', { ...bill, taxable: '9999.99' })).resolves.toMatchObject({ overBudget: null })
    await expect(call(billCreate, 'adm@x.com', { ...bill, vendorBillNo: 'INV-3', taxable: '0.02' })).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(call(billCreate, 'adm@x.com', { ...bill, vendorBillNo: 'INV-2', taxable: '0.01' })).resolves.toMatchObject({ overBudget: null })
    expect(bills()).toHaveLength(2)
  })
  it('budget is on taxable value: GST does not push a bill over', async () => {
    settings({ overBudget: 'block' })
    await expect(call(billCreate, 'adm@x.com', { ...bill, taxable: 10000, gstRateBp: 2800 })).resolves.toMatchObject({ overBudget: null })
  })
})

describe('unbudgeted', () => {
  it('no budget at all: block mode still books, no flag, no notification', async () => {
    settings({ overBudget: 'block' })
    await expect(call(billCreate, 'adm@x.com', { ...bill, taxable: 99_99_999 })).resolves.toMatchObject({ status: 'open', overBudget: null })
    expect(notifications()).toHaveLength(0)
  })
  it('a budget for another month or another head does not apply', async () => {
    settings({ overBudget: 'block' })
    fake.docs.set('crm_budgets/nov', { ...budget, periodKey: '2026-11', amountPaise: 1 })
    fake.docs.set('crm_budgets/labour', { ...budget, headId: 'Labour', amountPaise: 1 })
    await expect(call(billCreate, 'adm@x.com', bill)).resolves.toMatchObject({ overBudget: null })
  })
  it('a zero budget is a budget: any bill is over it', async () => {
    settings({ overBudget: 'block' })
    fake.docs.set('crm_budgets/b0', { ...budget, amountPaise: 0 })
    await expect(call(billCreate, 'adm@x.com', { ...bill, taxable: '0.01' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
})

describe('billCancel', () => {
  it('an empty or whitespace reason is refused and the bill is untouched', async () => {
    const { id } = await call(billCreate, 'adm@x.com', bill)
    for (const reason of ['', '   ', undefined, null, 42]) await expect(call(billCancel, 'adm@x.com', { id, reason })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(fake.docs.get(`crm_bills/${id}`)?.status).toBe('open')
  })
  it('refused with an active payment in each active status, using billId', async () => {
    const { id } = await call(billCreate, 'adm@x.com', bill)
    for (const status of ['requested', 'approved', 'paid']) {
      fake.docs.set('crm_vendor_payments/P1', { vendorId: 'V1', status, allocations: [{ billId: id, amountPaise: 100 }] })
      await expect(call(billCancel, 'adm@x.com', { id, reason: 'x' })).rejects.toMatchObject({ code: 'failed-precondition' })
    }
    expect(fake.docs.get(`crm_bills/${id}`)?.status).toBe('open')
  })
  it('allowed when the only payments are reversed or rejected', async () => {
    const { id } = await call(billCreate, 'adm@x.com', bill)
    fake.docs.set('crm_vendor_payments/P1', { vendorId: 'V1', status: 'reversed', allocations: [{ billId: id, amountPaise: 100 }] })
    fake.docs.set('crm_vendor_payments/P1-R', { vendorId: 'V1', status: 'reversed', reversalOf: 'P1', allocations: [{ billId: id, amountPaise: -100 }] })
    fake.docs.set('crm_vendor_payments/P2', { vendorId: 'V1', status: 'rejected', allocations: [{ billId: id, amountPaise: 100 }] })
    await expect(call(billCancel, 'adm@x.com', { id, reason: 'wrong' })).resolves.toEqual({ id })
  })
  it('an active payment for a different bill of the same vendor does not block', async () => {
    const { id } = await call(billCreate, 'adm@x.com', bill)
    fake.docs.set('crm_vendor_payments/P1', { vendorId: 'V1', status: 'approved', allocations: [{ billId: 'SOMEOTHER', amountPaise: 100 }] })
    await expect(call(billCancel, 'adm@x.com', { id, reason: 'x' })).resolves.toEqual({ id })
  })
  it('refused when the bill shows money paid even without a payment row', async () => {
    const { id } = await call(billCreate, 'adm@x.com', bill)
    fake.docs.set(`crm_bills/${id}`, { ...fake.docs.get(`crm_bills/${id}`), paidPaise: 1 })
    await expect(call(billCancel, 'adm@x.com', { id, reason: 'x' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it('refuses other roles and unknown bills', async () => {
    const { id } = await call(billCreate, 'adm@x.com', bill)
    await expect(call(billCancel, 'exe@x.com', { id, reason: 'x' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(call(billCancel, 'adm@x.com', { id: 'nope', reason: 'x' })).rejects.toMatchObject({ code: 'not-found' })
    await expect(call(billCancel, 'adm@x.com', { reason: 'x' })).rejects.toMatchObject({ code: 'not-found' })
  })
})

describe('numbering series bill', () => {
  it('each bill gets the bill series and a fresh number; refused bills use none', async () => {
    const a = await call(billCreate, 'adm@x.com', bill)
    await expect(call(billCreate, 'adm@x.com', bill)).rejects.toMatchObject({ code: 'already-exists' })
    const b = await call(billCreate, 'adm@x.com', { ...bill, vendorBillNo: 'INV-2' })
    expect(fake.docs.get(`crm_bills/${a.id}`)).toMatchObject({ series: 'bill', number: a.number })
    expect(fake.docs.get(`crm_bills/${b.id}`)).toMatchObject({ series: 'bill', number: b.number })
    const tail = (number: string) => Number(/(\d+)\D*$/.exec(number)?.[1])
    expect(tail(b.number)).toBe(tail(a.number) + 1)
    expect([...fake.docs.keys()].some(path => path.startsWith('number_counters/') && /bill/i.test(path))).toBe(true)
  })
  it('an expense (no vendor bill number) is numbered in the same series', async () => {
    const out = await call(billCreate, 'adm@x.com', { ...bill, kind: 'expense', vendorBillNo: '' })
    expect(fake.docs.get(`crm_bills/${out.id}`)).toMatchObject({ series: 'bill', kind: 'expense' })
    expect(out.number).toMatch(/BILL/)
  })
})

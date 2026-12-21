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

const { billCreate, billCancel } = await import('./bills')
type Fn = (r: unknown) => Promise<any>
const call = (fn: unknown, email: string, data: unknown) => (fn as Fn)({ auth: { token: { email, email_verified: true } }, data })
const bills = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('crm_bills/'))
const bill = { projectId: 'regal', vendorId: 'V1', vendorBillNo: 'INV-1', billDate: '2026-12-01', departmentId: 'Construction', headId: 'Materials', taxable: 10000, gstRateBp: 1800 }
const settings = (budget: Record<string, unknown> = {}) => fake.docs.set('shared_documents/crm_settings', { doc: { finance: { budget: { period: 'month', overBudget: 'flag', notify: ['accounts'], ...budget } } } })

beforeEach(() => {
  fake.reset()
  submitServerApproval.mockClear()
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('allowlist/exe@x.com', { role: 'executive' })
  fake.docs.set('crm_vendors/V1', { name: 'Shree', state: 'Karnataka', termsDays: 30, payeeKind: 'company', archived: false })
  settings()
})

describe('billCreate villa', () => {
  beforeEach(() => {
    fake.docs.set('crm_units/U1', { unitNo: '12', project: 'regal' })
    fake.docs.set('crm_units/U2', { unitNo: '5', project: 'other' })
  })
  it('stores the villa on the bill when it belongs to the project', async () => {
    const out = await call(billCreate, 'acc@x.com', { ...bill, unitId: 'U1' })
    expect(fake.docs.get(`crm_bills/${out.id}`)).toMatchObject({ unitId: 'U1', projectId: 'regal' })
  })
  it('leaves the villa off a shared bill, blank or missing', async () => {
    const a = await call(billCreate, 'acc@x.com', bill)
    const b = await call(billCreate, 'acc@x.com', { ...bill, vendorBillNo: 'INV-2', unitId: '' })
    expect(fake.docs.get(`crm_bills/${a.id}`)).not.toHaveProperty('unitId')
    expect(fake.docs.get(`crm_bills/${b.id}`)).not.toHaveProperty('unitId')
  })
  it('refuses a villa of another project, an unknown villa and a non-string id', async () => {
    for (const unitId of ['U2', 'GHOST', 7, { a: 1 }]) await expect(call(billCreate, 'acc@x.com', { ...bill, unitId })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(bills()).toHaveLength(0)
  })
})

describe('billCreate', () => {
  it('records a bill with number, tags, tax, due date and open status', async () => {
    const out = await call(billCreate, 'acc@x.com', bill)
    expect(out.status).toBe('open')
    expect(fake.docs.get(`crm_bills/${out.id}`)).toMatchObject({ number: out.number, series: 'bill', vendorId: 'V1', projectId: 'regal', taxablePaise: 1_000_000, totalPaise: 1_180_000, dueOn: '2026-12-31', status: 'open', paidPaise: 0, archived: false })
    expect(out.number).toMatch(/BILL/)
  })
  it('numbers bills one after another', async () => {
    const a = await call(billCreate, 'adm@x.com', bill)
    const b = await call(billCreate, 'adm@x.com', { ...bill, vendorBillNo: 'INV-2' })
    expect(a.number).not.toBe(b.number)
  })
  it('refuses a role without recordBill', async () => {
    await expect(call(billCreate, 'exe@x.com', bill)).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('refuses a duplicate vendor bill number, in any case', async () => {
    await call(billCreate, 'adm@x.com', bill)
    await expect(call(billCreate, 'adm@x.com', { ...bill, vendorBillNo: ' inv-1 ' })).rejects.toMatchObject({ code: 'already-exists' })
    expect(bills()).toHaveLength(1)
  })
  it('refuses an archived vendor, a missing vendor and an unknown department', async () => {
    fake.docs.set('crm_vendors/V1', { name: 'Shree', archived: true })
    await expect(call(billCreate, 'adm@x.com', bill)).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(billCreate, 'adm@x.com', { ...bill, vendorId: 'nope' })).rejects.toMatchObject({ code: 'not-found' })
    fake.docs.set('crm_vendors/V1', { name: 'Shree', archived: false })
    await expect(call(billCreate, 'adm@x.com', { ...bill, departmentId: 'Nope' })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(bills()).toHaveLength(0)
  })
})

describe('budget policy', () => {
  const budget = { entityId: 'sterlitee-developers-llp', projectId: 'regal', departmentId: 'Construction', headId: 'Materials', periodKey: '2026-12', amountPaise: 500_000 }
  const withBudget = () => fake.docs.set('crm_budgets/b1', budget)
  it('flag: books the bill, marks it and notifies', async () => {
    withBudget()
    const out = await call(billCreate, 'adm@x.com', bill)
    expect(out.status).toBe('open')
    expect(out.overBudget).toMatchObject({ mode: 'flag', budgetPaise: 500_000 })
    expect(fake.docs.get(`notifications/over-budget-${out.id}-acc@x.com`)).toMatchObject({ toEmail: 'acc@x.com' })
    expect(submitServerApproval).not.toHaveBeenCalled()
  })
  it('approval: pending-approval plus an over-budget approval', async () => {
    settings({ overBudget: 'approval' }); withBudget()
    const out = await call(billCreate, 'adm@x.com', bill)
    expect(out.status).toBe('pending-approval')
    expect(submitServerApproval).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ type: 'over-budget', subjectId: out.id, amount: 1_000_000 }))
  })
  it('block: refuses and stores nothing', async () => {
    settings({ overBudget: 'block' }); withBudget()
    await expect(call(billCreate, 'adm@x.com', bill)).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(bills()).toHaveLength(0)
  })
  it('within budget or unbudgeted: no flag', async () => {
    expect((await call(billCreate, 'adm@x.com', bill)).overBudget).toBeNull()
    fake.docs.set('crm_budgets/b1', { ...budget, amountPaise: 5_000_000 })
    expect((await call(billCreate, 'adm@x.com', { ...bill, vendorBillNo: 'INV-9' })).overBudget).toBeNull()
  })
  it('counts earlier bills in the same period, not cancelled ones', async () => {
    settings({ overBudget: 'block' })
    fake.docs.set('crm_budgets/b1', { ...budget, amountPaise: 1_500_000 })
    const first = await call(billCreate, 'adm@x.com', bill)
    await expect(call(billCreate, 'adm@x.com', { ...bill, vendorBillNo: 'INV-2' })).rejects.toMatchObject({ code: 'failed-precondition' })
    await call(billCancel, 'adm@x.com', { id: first.id, reason: 'duplicate' })
    await expect(call(billCreate, 'adm@x.com', { ...bill, vendorBillNo: 'INV-2' })).resolves.toHaveProperty('id')
  })
})

describe('billCancel', () => {
  it('needs a reason, keeps the record, and frees the vendor bill number', async () => {
    const { id } = await call(billCreate, 'adm@x.com', bill)
    await expect(call(billCancel, 'adm@x.com', { id })).rejects.toMatchObject({ code: 'invalid-argument' })
    await call(billCancel, 'acc@x.com', { id, reason: 'wrong vendor' })
    expect(fake.docs.get(`crm_bills/${id}`)).toMatchObject({ status: 'cancelled', cancelReason: 'wrong vendor', cancelledBy: 'acc@x.com' })
    await expect(call(billCreate, 'adm@x.com', bill)).resolves.toHaveProperty('id')
    await expect(call(billCancel, 'adm@x.com', { id, reason: 'again' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it('is refused while an active payment covers the bill', async () => {
    const { id } = await call(billCreate, 'adm@x.com', bill)
    fake.docs.set('crm_vendor_payments/P1', { vendorId: 'V1', status: 'requested', allocations: [{ rowId: id, amountPaise: 100 }] })
    await expect(call(billCancel, 'adm@x.com', { id, reason: 'x' })).rejects.toMatchObject({ code: 'failed-precondition' })
    fake.docs.set('crm_vendor_payments/P1', { vendorId: 'V1', status: 'reversed', allocations: [{ rowId: id, amountPaise: 100 }] })
    await expect(call(billCancel, 'adm@x.com', { id, reason: 'x' })).resolves.toEqual({ id })
  })
})

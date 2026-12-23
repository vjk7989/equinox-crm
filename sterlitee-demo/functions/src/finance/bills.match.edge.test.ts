import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authed, createFake } from '../phase4/testKit'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('../phase4/testKit').createFake> }))
vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async original => ({ ...(await original<object>()), getFirestore: () => fake.current!.db }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (first: unknown, second?: unknown) => second ?? first }
})

const { billCreate, billCancel } = await import('./bills')
const { vendorPaymentRequest, vendorPaymentRecord, vendorPaymentReverse } = await import('./vendorPayments')
const { billRematch, billReleaseRequest } = await import('../procurement/billMatch')
const { procGrnSave, procGrnInspect, procGrnCancel } = await import('../procurement/grn')
const { crmApprovalDecide, crmApprovalSubmit } = await import('../crmApprovals')

const raw = (fn: unknown, request: unknown) => (fn as (request: unknown) => Promise<any>)(request)
const call = (fn: unknown, email: string, data: unknown = {}) => raw(fn, { auth: authed(email), data })
const doc = (path: string) => fake.current!.docs.get(path) as any
const put = (path: string, data: object) => fake.current!.docs.set(path, data as never)
const patch = (path: string, data: object) => put(path, { ...doc(path), ...data })
const code = (value: string) => ({ code: value })
const REFUSED = code('failed-precondition')
const BAD = code('invalid-argument')
const DENIED = code('permission-denied')
const states = (results: PromiseSettledResult<unknown>[]) => results.map(row => row.status).sort()
const ACC = 'acc@x.com'
const ENTITY = 'sterlitee-developers-llp'
const PROJECT = 'Sterlitee Heights'

beforeEach(() => {
  fake.current = createFake()
  for (const [name, role] of [['adm', 'admin'], ['adm2', 'admin'], ['acc', 'accounts'], ['exe', 'executive']]) put(`allowlist/${name}@x.com`, { role })
  for (const vendor of ['v1', 'v2']) put(`crm_vendors/${vendor}`, { name: vendor, state: '', termsDays: 30, payeeKind: 'company', archived: false })
  settings({})
  order()
  receipt('g1')
})
// Firestore refuses undefined values; the in-memory one does not.
const holes = () => [...fake.current!.docs].flatMap(([path, data]) => {
  const look = (value: any, at: string): string[] => value === undefined ? [at] : value && typeof value === 'object' ? Object.entries(value).flatMap(([key, row]) => look(row, `${at}.${key}`)) : []
  return look(data, path)
})
afterEach(() => expect(holes()).toEqual([]))

const settings = (finance: object, approvals: object = {}) => put('shared_documents/crm_settings', { doc: { finance, approvals } })
const procurement = (data: object) => put('procurement_settings/main', { version: 1, ...data })
const goods = (itemId = 'cement', extra: object = {}) => ({ itemId, name: itemId, unitId: 'nos', categoryId: 'civil', qty: 10, ratePaise: 1000, gstRateBp: 1800, amountPaise: 10_000, ...extra })
const order = (extra: object = {}, id = 'po1') => put(`purchase_orders/${id}`, { number: 'PO-1', requisitionId: 'r1', vendorId: 'v1', vendorName: 'v1', entityId: ENTITY, projectId: PROJECT, lines: [goods()], totalPaise: 11_800, status: 'approved', version: 3, ...extra })
const got = (acceptedQty = 10, itemId = 'cement') => ({ itemId, name: itemId, unitId: 'nos', categoryId: 'civil', receivedQty: 10, acceptedQty, reason: '' })
const receipt = (id: string, extra: object = {}) => put(`grns/${id}`, { number: id, orderId: 'po1', orderNumber: 'PO-1', vendorId: 'v1', vendorName: 'v1', entityId: ENTITY, projectId: PROJECT, storeId: 'main', receivedOn: '2026-01-05', lines: [got()], status: 'inspected', version: 2, history: [], ...extra })
const PLAIN = { projectId: PROJECT, vendorId: 'v1', vendorBillNo: 'INV-1', billDate: '2026-12-01', departmentId: 'Construction', headId: 'Materials', taxable: '100.00', gstRateBp: 1800 }
const plain = (extra: object = {}, by = ACC) => call(billCreate, by, { ...PLAIN, ...extra })
let count = 0
const matched = (extra: object = {}) => plain({ vendorBillNo: `M-${++count}`, poId: 'po1', grnIds: ['g1'], ...extra })
const bill = (id: string) => doc(`crm_bills/${id}`)
const cancel = (id: string) => call(billCancel, ACC, { id, reason: 'r' })
const rematch = (id: string, grnIds?: string[]) => call(billRematch, ACC, { id, grnIds })
const release = async (id: string, by = ACC) => (await call(billReleaseRequest, by, { id, reason: 'agreed with vendor' })).approvalId as string
const decide = (id: string, decision = 'approve', by = 'adm@x.com') => call(crmApprovalDecide, by, { id, decision, note: 'ok' })
const request = async (billId: string, amount = '50.00') => (await call(vendorPaymentRequest, ACC, { vendorId: 'v1', allocations: [{ billId, amount }] })).id as string
const record = (id: string) => call(vendorPaymentRecord, ACC, { id, mode: 'Cash', paidOn: '2026-12-02' })
const paymentApproval = (id: string) => [...fake.current!.docs].find(([path, data]) => path.startsWith('approvals/') && (data as any).subjectId === id)![0].split('/')[1]
const GOODS = /amount is more/
const GST = /GST is more/
const SHORT = 'The amount is less than the goods received'

// Serialisable transactions: writes wait for commit, and a changed read runs the work again.
const serialisable = () => {
  const { db, docs } = fake.current!
  let retries = 0
  const direct = db.runTransaction
  db.runTransaction = async work => {
    for (;;) {
      const reads: [any, string][] = []
      const writes: [string, any, any][] = []
      const look = async (target: any) => direct(async tx => (tx as any).get(target))
      const print = (found: any) => JSON.stringify(found.docs ? found.docs.map((row: any) => [row.id, row.data()]) : found.data() ?? null)
      // A failure on figures that changed mid-way is retried too: real transactions read one consistent snapshot.
      const outcome = await work({
        get: async (target: any) => { const found = await look(target); reads.push([target, print(found)]); await new Promise(done => setTimeout(done, 1)); return found },
        set: (ref: any, data: any) => writes.push(['set', ref, data]), update: (ref: any, data: any) => writes.push(['update', ref, data]), create: (ref: any, data: any) => writes.push(['create', ref, data]),
      }).then(value => ({ value }), (error: unknown) => ({ error }))
      const fits = (data: any, [field, op, value]: any) => (op === 'in' ? value.includes(data[field]) : (data[field] ?? null) === value)
      const rows = ({ name, filters }: any) => [...docs].filter(([path, data]) => path.startsWith(`${name}/`) && path.split('/').length === name.split('/').length + 1 && filters.every((test: any) => fits(data, test)))
      const now = reads.map(([target]) => (target.path ? { data: () => docs.get(target.path) } : { docs: rows(target).map(([path, data]) => ({ id: path.split('/').pop(), data: () => data })) }))
      if (now.some((found, index) => print(found) !== reads[index][1])) { retries++; continue }
      if ('error' in outcome) throw outcome.error
      for (const [kind, ref, data] of writes) docs.set(ref.path, structuredClone(kind === 'update' ? { ...docs.get(ref.path), ...data } : data))
      return outcome.value
    }
  }
  return () => retries
}

describe('a bill without a purchase order', () => {
  const STORED = { kind: 'bill', entityId: ENTITY, projectId: PROJECT, vendorId: 'v1', vendorBillNo: 'INV-1', billDate: '2026-12-01', dueOn: '2026-12-31', departmentId: 'Construction', headId: 'Materials', taxablePaise: 10_000, gstRateBp: 1800,
    tax: { cgst: 900, sgst: 900, igst: 0 }, tdsSection: '', tdsPaise: 0, totalPaise: 11_800, netPayablePaise: 11_800, series: 'bill', paidPaise: 0, status: 'open', overBudget: null, archived: false, createdBy: ACC }
  const budget = (overBudget: string) => {
    settings({ budget: { period: 'month', overBudget, notify: ['accounts'] } })
    put('crm_budgets/b', { entityId: ENTITY, projectId: PROJECT, departmentId: 'Construction', headId: 'Materials', periodKey: '2026-12', amountPaise: 5000 })
  }
  it('stores and answers exactly the fields it did before', async () => {
    const made = await plain()
    expect(made).toEqual({ id: made.id, number: made.number, status: 'open', overBudget: null })
    expect(bill(made.id)).toEqual({ ...STORED, number: made.number, created: expect.anything() })
    expect(doc('crm_bill_keys/v1_inv-1')).toEqual({ billId: made.id, vendorId: 'v1', active: true })
    expect(doc('grns/g1').billId).toBeUndefined()
  })
  it('ignores blank order fields a screen may send, and a forged claim mark', async () => {
    for (const [index, extra] of [{ poId: '', grnIds: [] }, { poId: null, grnIds: null }, { fromClaim: true }].entries()) {
      const made = await plain({ vendorBillNo: `I-${index}`, billDate: `2026-12-0${index + 1}`, ...extra })
      expect(Object.keys(bill(made.id)).sort()).toEqual([...Object.keys(STORED), 'created', 'number'].sort())
    }
    procurement({ poRequiredKinds: ['bill'] })
    await expect(plain({ vendorBillNo: 'I-9', fromClaim: true })).rejects.toMatchObject(REFUSED)
  })
  it('flags, blocks or asks approval over budget as before', async () => {
    budget('flag')
    const flagged = await plain()
    const overBudget = { mode: 'flag', budgetPaise: 5000, afterPaise: 10_000, periodKey: '2026-12' }
    expect(flagged).toEqual({ id: flagged.id, number: flagged.number, status: 'open', overBudget })
    expect(doc(`notifications/over-budget-${flagged.id}-${ACC}`)).toMatchObject({ kind: 'over_budget' })
    budget('block')
    await expect(plain({ vendorBillNo: 'X' })).rejects.toMatchObject(REFUSED)
    budget('approval')
    const waiting = await plain({ vendorBillNo: 'Y', billDate: '2026-12-03' })
    expect(waiting.status).toBe('pending-approval')
    expect(doc(`approvals/${paymentApproval(waiting.id)}`)).toMatchObject({ type: 'over-budget', amount: 10_000, requestedBy: ACC })
    await decide(paymentApproval(waiting.id))
    expect(bill(waiting.id).status).toBe('open')
  })
  it('is paid, reversed and cancelled as before', async () => {
    const { id } = await plain()
    const payment = await request(id, '118.00')
    await expect(cancel(id)).rejects.toMatchObject(REFUSED)
    await decide(paymentApproval(payment))
    await record(payment)
    expect(bill(id)).toMatchObject({ paidPaise: 11_800, status: 'paid' })
    await expect(cancel(id)).rejects.toMatchObject(REFUSED)
    await call(vendorPaymentReverse, ACC, { id: payment, reason: 'r' })
    await cancel(id)
    expect(bill(id)).toMatchObject({ paidPaise: 0, status: 'cancelled', cancelReason: 'r', cancelledBy: ACC })
    expect(doc('crm_bill_keys/v1_inv-1')).toEqual({ billId: id, vendorId: 'v1', active: false })
    await expect(cancel(id)).rejects.toMatchObject(REFUSED)
    await expect(plain()).resolves.toMatchObject({ status: 'open' })
  })
  it('still refuses the same vendor bill number', async () => {
    await plain()
    await expect(plain({ vendorBillNo: ' inv-1', poId: 'po1', grnIds: ['g1'] })).rejects.toMatchObject(code('already-exists'))
    expect(doc('grns/g1').billId).toBeUndefined()
  })
  it('is refused only for the kinds the admin lists', async () => {
    procurement({ poRequiredKinds: ['bill'] })
    await expect(plain()).rejects.toMatchObject(REFUSED)
    await expect(plain({ kind: 'expense', vendorBillNo: '' })).resolves.toMatchObject({ status: 'open' })
    await expect(matched()).resolves.toMatchObject({ matchStatus: 'matched' })
  })
})

describe('matching', () => {
  it('claims the receipt and leaves an exact bill payable', async () => {
    const made = await matched()
    expect(made).toMatchObject({ status: 'open', matchStatus: 'matched', matchReasons: [] })
    expect(bill(made.id).hold).toBeUndefined()
    expect(doc('grns/g1').billId).toBe(made.id)
    await expect(request(made.id)).resolves.toBeTruthy()
  })
  it.each([['100.01', 0, true], ['100.02', 0, false], ['105.01', 5, true], ['105.02', 5, false], ['99.99', 0, true], ['94.99', 5, true]])('taxable %s at %s%% tolerance passes: %s', async (taxable, amountTolerancePct, passes) => {
    procurement({ amountTolerancePct })
    const made = await matched({ taxable })
    if (passes) expect(made.matchReasons).toEqual([])
    else expect(made).toMatchObject({ hold: true, matchReasons: [expect.stringMatching(GOODS)] })
  })
  it('allows one paisa of GST and not two', async () => {
    expect((await matched({ gstRateBp: 1801 })).matchReasons).toEqual([])
    receipt('g2')
    expect((await matched({ gstRateBp: 1802, grnIds: ['g2'] })).matchReasons).toEqual([expect.stringMatching(GST)])
  })
  it('allows a paisa for each line of each receipt', async () => {
    order({ lines: [goods(), goods('wire')] })
    receipt('g2', { lines: [got(10), got(10, 'wire')] })
    expect((await matched({ taxable: '300.03', grnIds: ['g1', 'g2'] })).matchReasons).toEqual([])
    receipt('g1'); receipt('g2', { lines: [got(10), got(10, 'wire')] })
    expect((await matched({ taxable: '300.04', gstRateBp: 0, grnIds: ['g1', 'g2'] })).matchReasons).toEqual([expect.stringMatching(GOODS)])
  })
  it('counts accepted goods only, and a receipt named twice once', async () => {
    receipt('g1', { lines: [got(9)] })
    expect((await matched()).matchReasons).toEqual([expect.stringMatching(GOODS), expect.stringMatching(GST)])
    receipt('g2')
    expect((await matched({ taxable: '200.00', grnIds: ['g2', 'g2'] })).matchReasons).toEqual([expect.stringMatching(GOODS), expect.stringMatching(GST)])
  })
  it('gives no paisa for goods wholly rejected', async () => {
    receipt('g1', { lines: [got(0)] })
    expect((await matched({ taxable: '0.01', gstRateBp: 0 })).hold).toBe(true)
  })
  it.each([
    ['vendor', { vendorId: 'v2' }], ['company', { entityId: 'other' }], ['project', { projectId: 'other' }], ['status', { status: 'draft' }],
  ])('holds a bill whose order has another %s', async (_what, extra) => {
    order(extra)
    const made = await matched()
    expect(made).toMatchObject({ hold: true, matchStatus: 'mismatch' })
    expect(made.matchReasons).toHaveLength(1)
    await expect(request(made.id)).rejects.toMatchObject(REFUSED)
  })
  it('holds a bill with no receipt or an uninspected one', async () => {
    expect((await matched({ grnIds: [] })).matchReasons).toEqual(expect.arrayContaining(['No goods receipt is named']))
    receipt('g2', { status: 'received', lines: [got(0)] })
    expect((await matched({ grnIds: ['g2'] })).matchReasons).toEqual(expect.arrayContaining(['A goods receipt is not inspected yet']))
  })
  it('refuses unknown orders, foreign or cancelled receipts and bad lists, saving nothing', async () => {
    receipt('other', { orderId: 'po2' })
    receipt('gone', { status: 'cancelled' })
    for (const grnIds of [['other'], ['gone'], ['none'], ['g1', 'none'], 'g1', [''], ['a/b'], [7], Array.from({ length: 51 }, (_, index) => `g${index}`)]) await expect(matched({ grnIds })).rejects.toMatchObject(BAD)
    await expect(matched({ poId: 'none' })).rejects.toMatchObject(code('not-found'))
    await expect(matched({ poId: 'a/b' })).rejects.toMatchObject(BAD)
    await expect(matched({ poId: '' })).rejects.toMatchObject(BAD)
    expect([...fake.current!.docs.keys()].filter(path => path.startsWith('crm_bills/'))).toEqual([])
    expect(doc('grns/g1').billId).toBeUndefined()
  })
  it.each([['99.98', 0], ['94.98', 5], ['0.01', 0]])('holds taxable %s at %s%% tolerance as short', async (taxable, amountTolerancePct) => {
    procurement({ amountTolerancePct })
    const made = await matched({ taxable })
    expect(made).toMatchObject({ hold: true, matchReasons: [SHORT] })
    await expect(request(made.id, '0.01')).rejects.toMatchObject(REFUSED)
  })
  it('does not hold a bill for GST below the order', async () => expect((await matched({ gstRateBp: 0 })).matchReasons).toEqual([]))
  it('counts the receipt as fully billed once a short bill is released', async () => {
    const short = await matched({ taxable: '60.00' })
    await decide(await release(short.id))
    await expect(request(short.id)).resolves.toBeTruthy()
    expect(await matched({ taxable: '40.00' })).toMatchObject({ hold: true, matchReasons: expect.arrayContaining(['A goods receipt is already billed']) })
    expect(doc('grns/g1').billId).toBe(short.id)
  })
})

describe('a billed receipt', () => {
  it('cannot be billed twice, edited or cancelled until its bill is cancelled', async () => {
    const first = await matched()
    const second = await matched({ taxable: '50.00' })
    expect(second).toMatchObject({ hold: true, matchReasons: expect.arrayContaining(['A goods receipt is already billed']) })
    expect(doc('grns/g1').billId).toBe(first.id)
    const drop = () => call(procGrnCancel, 'adm@x.com', { id: 'g1', version: 2, reason: 'r' })
    await expect(drop()).rejects.toMatchObject(REFUSED)
    await cancel(second.id)
    expect(doc('grns/g1').billId).toBe(first.id)
    await cancel(first.id)
    expect((await matched()).matchStatus).toBe('matched')
  })
  it('is locked for editing but can still be inspected, and then matches', async () => {
    receipt('g1', { status: 'received', version: 1, lines: [got(0)] })
    const made = await matched()
    await expect(call(procGrnSave, 'adm@x.com', { id: 'g1', version: 1, orderId: 'po1', storeId: 'main', receivedOn: '2026-01-05', lines: [{ itemId: 'cement', qty: 1 }] })).rejects.toMatchObject(REFUSED)
    await call(procGrnInspect, 'adm@x.com', { id: 'g1', version: 1, lines: [{ itemId: 'cement', acceptedQty: 10 }] })
    expect(doc('grns/g1').billId).toBe(made.id)
    expect(await rematch(made.id)).toMatchObject({ hold: false, matchReasons: [] })
  })
  it('cannot be billed again after a second bill for it was released and the first cancelled', async () => {
    const first = await matched()
    const second = await matched({ taxable: '99.00' })
    await decide(await release(second.id))
    await cancel(first.id)
    expect(await matched({ taxable: '98.00' })).toMatchObject({ hold: true })
  })
  it('goes to one of two bills saved together', async () => {
    const retries = serialisable()
    const made = await Promise.all([matched(), matched()])
    expect(made.map(row => row.matchStatus).sort()).toEqual(['matched', 'mismatch'])
    expect(doc('grns/g1').billId).toBe(made.find(row => row.matchStatus === 'matched').id)
    expect(retries()).toBeGreaterThan(0)
  })
  it('is billed or cancelled, not both, when done together', async () => {
    put('stock_levels/main_cement', { storeId: 'main', itemId: 'cement', name: 'cement', unitId: 'nos', qty: 10, reorderQty: 0, reorderVersion: 0, low: false })
    serialisable()
    expect(states(await Promise.allSettled([matched(), call(procGrnCancel, 'adm@x.com', { id: 'g1', version: 2, reason: 'r' })]))).toEqual(['fulfilled', 'rejected'])
    expect(!!doc('grns/g1').billId && doc('grns/g1').status === 'cancelled').toBe(false)
  })
  it('is freed by cancelling a bill whose budget approval was refused', async () => {
    settings({ budget: { period: 'month', overBudget: 'approval', notify: [] } })
    put('crm_budgets/b', { entityId: ENTITY, projectId: PROJECT, departmentId: 'Construction', headId: 'Materials', periodKey: '2026-12', amountPaise: 5000 })
    const { id } = await matched()
    await decide(paymentApproval(id), 'reject')
    expect(bill(id).status).toBe('rejected')
    await cancel(id)
    expect(doc('grns/g1').billId).toBe('')
  })
})

describe('a held bill', () => {
  const heldId = async () => (await matched({ taxable: '150.00' })).id as string
  it('is refused in a request beside a good bill, and changes nothing', async () => {
    const id = await heldId()
    const { id: good } = await plain()
    await expect(call(vendorPaymentRequest, ACC, { vendorId: 'v1', allocations: [{ billId: good, amount: 1 }, { billId: id, amount: 1 }] })).rejects.toMatchObject(REFUSED)
    expect([...fake.current!.docs.keys()].some(path => path.startsWith('crm_vendor_payments/'))).toBe(false)
  })
  it('stays held when its budget is approved, and stays over budget when released first', async () => {
    settings({ budget: { period: 'month', overBudget: 'approval', notify: [] } })
    put('crm_budgets/b', { entityId: ENTITY, projectId: PROJECT, departmentId: 'Construction', headId: 'Materials', periodKey: '2026-12', amountPaise: 5000 })
    const id = await heldId()
    await decide(paymentApproval(id))
    expect(bill(id)).toMatchObject({ status: 'open', hold: true })
    await expect(request(id)).rejects.toMatchObject(REFUSED)
    receipt('g2')
    const { id: other } = await matched({ taxable: '160.00', grnIds: ['g2'] })
    await decide(await release(other))
    expect(bill(other)).toMatchObject({ status: 'pending-approval', hold: false })
    await expect(request(other)).rejects.toMatchObject(REFUSED)
  })
  it('is cleared by an approved release only', async () => {
    const id = await heldId()
    const first = await release(id)
    expect(doc(`approvals/${first}`)).toMatchObject({ type: 'bill-release', amount: bill(id).totalPaise, approverRoles: ['admin'] })
    await expect(call(crmApprovalDecide, 'adm@x.com', { id: first, decision: 'reduce', amount: 1 })).rejects.toMatchObject(BAD)
    await decide(first, 'reject')
    expect(bill(id).hold).toBe(true)
    await decide(await release(id))
    expect(bill(id)).toMatchObject({ hold: false, releasedBy: 'adm@x.com', matchStatus: 'mismatch' })
    await expect(request(id)).resolves.toBeTruthy()
    await expect(release(id)).rejects.toMatchObject(REFUSED)
  })
  it('follows the own-request rules, and nobody but the approver releases it', async () => {
    settings({}, { selfApprove: false, adminOverride: false })
    const id = await heldId()
    const approvalId = await release(id, 'adm@x.com')
    await expect(decide(approvalId)).rejects.toMatchObject(REFUSED)
    await expect(decide(approvalId, 'approve', ACC)).rejects.toMatchObject(REFUSED)
    expect(bill(id).hold).toBe(true)
    await decide(approvalId, 'approve', 'adm2@x.com')
    expect(bill(id).hold).toBe(false)
  })
  it('cannot be released from the browser, without a reason, or once cancelled', async () => {
    const id = await heldId()
    await expect(call(crmApprovalSubmit, 'adm@x.com', { type: 'bill-release', subjectId: id, amount: 1 })).rejects.toMatchObject(DENIED)
    await expect(call(billReleaseRequest, ACC, { id, reason: ' ' })).rejects.toMatchObject(BAD)
    const approvalId = await release(id)
    await cancel(id)
    await expect(decide(approvalId)).rejects.toMatchObject(REFUSED)
    await expect(release(id)).rejects.toMatchObject(REFUSED)
    await expect(rematch(id)).rejects.toMatchObject(REFUSED)
    expect(bill(id).status).toBe('cancelled')
  })
  it('matches again as goods arrive, and closes a release asked for the old form', async () => {
    const { id } = await matched({ taxable: '200.00' })
    const stale = await release(id)
    receipt('g2')
    receipt('g3', { orderId: 'po2' })
    await expect(rematch(id, ['g3'])).rejects.toMatchObject(BAD)
    expect(doc(`approvals/${stale}`).status).toBe('pending')
    expect(await rematch(id, ['g2'])).toEqual({ id, hold: false, matchReasons: [] })
    expect(bill(id)).toMatchObject({ grnIds: ['g1', 'g2'], matchStatus: 'matched', hold: false })
    expect(doc('grns/g2').billId).toBe(id)
    expect(doc(`approvals/${stale}`).status).toBe('rejected')
    await expect(rematch(id)).rejects.toMatchObject(REFUSED)
    await cancel(id)
    expect([doc('grns/g1').billId, doc('grns/g2').billId]).toEqual(['', ''])
  })
  it('takes the receipt once the other bill is cancelled', async () => {
    const first = await matched()
    const second = await matched({ taxable: '100.01' })
    expect((await rematch(second.id)).hold).toBe(true)
    await cancel(first.id)
    expect(doc('grns/g1').billId).toBe(second.id)
    expect(bill(second.id).hold).toBe(true)
    expect((await rematch(second.id)).hold).toBe(false)
  })
  it('that got the receipt blocks a third bill, and passes it on or frees it when cancelled', async () => {
    const first = await matched()
    const second = await matched({ taxable: '150.00' })
    await cancel(first.id)
    const third = await matched()
    expect(third.matchReasons).toEqual(['A goods receipt is already billed', expect.stringMatching(GOODS), expect.stringMatching(GST)])
    await cancel(second.id)
    expect(doc('grns/g1').billId).toBe(third.id)
    await cancel(third.id)
    expect(doc('grns/g1').billId).toBe('')
  })
  it('gives way to a released one when a receipt passes on, and dead bills get none', async () => {
    const first = await matched()
    const waiting = await matched()
    const released = await matched()
    await decide(await release(released.id))
    await cancel(first.id)
    expect(doc('grns/g1').billId).toBe(released.id)
    await cancel(waiting.id)
    await cancel(released.id)
    expect(doc('grns/g1').billId).toBe('')
  })
  it('gets only the receipts it names', async () => {
    receipt('g2')
    const first = await matched({ taxable: '200.00', grnIds: ['g1', 'g2'] })
    const second = await matched({ grnIds: ['g2'] })
    await cancel(first.id)
    expect([doc('grns/g1').billId, doc('grns/g2').billId]).toEqual(['', second.id])
  })
  it('matched again by two bills together gives the receipt to one', async () => {
    const [one, two] = [(await matched({ grnIds: [] })).id, (await matched({ grnIds: [], taxable: '99.00' })).id]
    serialisable()
    const results = await Promise.all([rematch(one, ['g1']), rematch(two, ['g1'])])
    expect(results.map(row => row.hold).sort()).toEqual([false, true])
  })
  it('without an order cannot be matched again', async () => {
    procurement({ holdDuplicates: true })
    await plain()
    const { id } = await plain({ vendorBillNo: 'INV-2' })
    await expect(rematch(id)).rejects.toMatchObject(REFUSED)
  })
  it('is closed to staff without the finance right and to portal or signed-out callers', async () => {
    const id = await heldId()
    for (const fn of [billRematch, billReleaseRequest]) {
      await expect(call(fn, 'exe@x.com', { id, reason: 'r' })).rejects.toMatchObject(DENIED)
      await expect(raw(fn, { auth: authed(ACC, { portalPartnerId: 'p' }), data: { id, reason: 'r' } })).rejects.toMatchObject(DENIED)
      await expect(raw(fn, { data: { id, reason: 'r' } })).rejects.toMatchObject(code('unauthenticated'))
    }
  })
})

describe('a hold set after a payment began', () => {
  const hold = (id: string) => patch(`crm_bills/${id}`, { hold: true })
  it.each(['requested', 'approved'])('stops recording a %s payment, and lets it through once released', async stage => {
    const { id } = await matched()
    const payment = await request(id)
    if (stage === 'approved') await decide(paymentApproval(payment))
    hold(id)
    if (stage === 'requested') await decide(paymentApproval(payment))
    await expect(record(payment)).rejects.toMatchObject(REFUSED)
    expect(bill(id)).toMatchObject({ paidPaise: 0, status: 'open' })
    expect(doc(`crm_vendor_payments/${payment}`)).toMatchObject({ status: 'approved' })
    await decide(await release(id))
    await record(payment)
    expect(bill(id)).toMatchObject({ paidPaise: 5000, status: 'part-paid' })
  })
  it('on a part-paid bill stops the rest, keeps what is paid and allows a reversal', async () => {
    const { id } = await matched()
    const payment = await request(id)
    await decide(paymentApproval(payment))
    await record(payment)
    hold(id)
    await expect(request(id, '1.00')).rejects.toMatchObject(REFUSED)
    expect(await rematch(id)).toMatchObject({ hold: false })
    expect(bill(id)).toMatchObject({ paidPaise: 5000, status: 'part-paid' })
    hold(id)
    await call(vendorPaymentReverse, ACC, { id: payment, reason: 'r' })
    expect(bill(id)).toMatchObject({ paidPaise: 0, status: 'open', hold: true })
  })
})

describe('a possible duplicate', () => {
  it('is warned about and stays payable by default', async () => {
    const first = await plain()
    const second = await plain({ vendorBillNo: 'INV-2' })
    expect(first.warning).toBeUndefined()
    expect(second.warning).toContain(first.number)
    expect(bill(second.id)).toMatchObject({ duplicateOf: first.id, duplicateHold: false })
    expect(bill(second.id).hold).toBeUndefined()
    await expect(request(second.id)).resolves.toBeTruthy()
  })
  it.each([[{ billDate: '2026-12-02' }], [{ taxable: '100.01' }], [{ vendorId: 'v2' }], [{ gstRateBp: 1200 }]])('is not one with %j', async extra => {
    procurement({ holdDuplicates: true })
    await plain()
    expect(await plain({ vendorBillNo: 'INV-2', ...extra })).not.toHaveProperty('duplicateOf')
  })
  it('ignores a cancelled bill', async () => {
    procurement({ holdDuplicates: true })
    await cancel((await plain()).id)
    expect(await plain({ vendorBillNo: 'INV-2' })).not.toHaveProperty('duplicateOf')
  })
  it('is held when the admin asks, and a match alone does not free it', async () => {
    procurement({ holdDuplicates: true })
    await plain()
    const made = await matched()
    expect(made).toMatchObject({ hold: true, matchStatus: 'matched', duplicateHold: true })
    expect(await rematch(made.id)).toMatchObject({ hold: true, matchReasons: [] })
    await decide(await release(made.id))
    await expect(request(made.id)).resolves.toBeTruthy()
  })
  it('is seen when two are saved together', async () => {
    procurement({ holdDuplicates: true })
    serialisable()
    const made = await Promise.all([plain(), plain({ vendorBillNo: 'INV-2' })])
    expect(made.filter(row => row.hold === true)).toHaveLength(1)
  })
})

describe('cancelling', () => {
  it('and requesting payment together do only one', async () => {
    const { id } = await matched()
    serialisable()
    expect(states(await Promise.allSettled([cancel(id), request(id)]))).toEqual(['fulfilled', 'rejected'])
  })
  it('twice together frees the receipt once and leaves a new claim alone', async () => {
    const { id } = await matched()
    serialisable()
    expect(states(await Promise.allSettled([cancel(id), cancel(id)]))).toEqual(['fulfilled', 'rejected'])
    const next = await matched()
    await expect(cancel(id)).rejects.toMatchObject(REFUSED)
    expect(doc('grns/g1').billId).toBe(next.id)
  })
})

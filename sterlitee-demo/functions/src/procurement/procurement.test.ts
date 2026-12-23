import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authed, createFake } from '../phase4/testKit'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('../phase4/testKit').createFake> }))
vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async original => ({ ...(await original<object>()), getFirestore: () => fake.current!.db }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (first: unknown, second?: unknown) => second ?? first }
})

const reqs = await import('./requisitions')
const rfqs = await import('./rfq')
const orders = await import('./orders')
const grns = await import('./grn')
const stock = await import('./stock')
const held = await import('./billMatch')
const kyc = await import('./vendorKyc')
const perf = await import('./performance')
const { billCreate, billCancel } = await import('../finance/bills')
const { vendorPaymentRequest } = await import('../finance/vendorPayments')
const { buildSteps, sanitizeApprovals } = await import('../crm/approvalsLib')
const { crmApprovalDecide } = await import('../crmApprovals')

const call = (fn: unknown, email: string, data: unknown = {}) => (fn as (request: unknown) => Promise<any>)({ auth: authed(email, {} as never), data })
const doc = (path: string) => fake.current!.docs.get(path) as any
const put = (path: string, data: object) => fake.current!.docs.set(path, data as never)

beforeEach(() => {
  fake.current = createFake()
  const users = [['adm', 'admin'], ['buy', 'purchase'], ['site', 'engineer'], ['exe', 'executive']]
  for (const [name, role] of users) put(`allowlist/${name}@x.com`, { role })
  put('shared_documents/access', { doc: { users: users.map(([name, roleId]) => ({ email: `${name}@x.com`, name, roleId, status: 'Active' })) } })
  put('procurement_settings/main', { buyRoles: ['purchase'], requestRoles: ['engineer'], version: 1 })
  for (const vendor of ['v1', 'v2', 'v3']) put(`crm_vendors/${vendor}`, { name: vendor, state: 'Telangana' })
})

const item = async () => (await call(reqs.procItemSave, 'buy@x.com', { name: 'Cement', categoryId: 'civil', unitId: 'bag', gstRateBp: 1800 })).id as string
const requisition = async (by = 'site@x.com') => {
  const itemId = await item()
  const made = await call(reqs.procRequisitionSave, by, { projectId: 'Sterlitee Heights', neededBy: '2027-01-15', lines: [{ itemId, qty: 2.5, estRatePaise: 40_000 }] })
  return { ...made, itemId }
}
const approved = async () => {
  const made = await requisition()
  const { approvalId } = await call(reqs.procRequisitionSubmit, 'site@x.com', { id: made.id, version: 1 })
  await call(crmApprovalDecide, 'adm@x.com', { id: approvalId, decision: 'approve', note: 'ok' })
  return made
}

describe('the Purchase page in the menu', () => {
  it('is published to every role named in the settings, admin left out', async () => {
    await call(reqs.procSettingsSave, 'adm@x.com', { version: 1, requestRoles: ['engineer'], buyRoles: ['purchase', 'admin'], viewRoles: ['auditor'], storeRoles: ['engineer', 'keeper'] })
    expect(doc('shared_documents/crm_settings').doc.permissions.purchaseRoles).toEqual(['engineer', 'purchase', 'auditor', 'keeper'])
  })
})

describe('requisitions', () => {
  it('are numbered, totalled in paise and approved through the approval engine', async () => {
    const { id, number } = await approved()
    expect(number).toMatch(/REQUISITION/)
    expect(doc(`requisitions/${id}`)).toMatchObject({ status: 'approved', totalPaise: 100_000 })
  })

  it('cannot be changed while approval is pending, and a stale save is refused', async () => {
    const { id, itemId } = await requisition()
    const change = (version: number) => call(reqs.procRequisitionSave, 'site@x.com', { id, version, projectId: 'Sterlitee Heights', neededBy: '2027-01-15', lines: [{ itemId, qty: 9, estRatePaise: 1 }] })
    await expect(change(7)).rejects.toMatchObject({ code: 'aborted' })
    await call(reqs.procRequisitionSubmit, 'site@x.com', { id, version: 1 })
    await expect(change(2)).rejects.toMatchObject({ code: 'failed-precondition' })
  })

  it('are closed to other roles', async () => {
    await expect(call(reqs.procList, 'exe@x.com', { kind: 'requisition' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(call(reqs.procItemSave, 'site@x.com', {})).rejects.toMatchObject({ code: 'permission-denied' })
  })
})

describe('quotes', () => {
  const asked = async (dueDate = '2099-01-01') => {
    const made = await approved()
    const rfq = await call(rfqs.procRfqSave, 'buy@x.com', { requisitionId: made.id, vendorIds: ['v1', 'v2'], dueDate })
    const quote = (vendorId: string, ratePaise: number, version?: number) => call(rfqs.procQuoteSave, 'buy@x.com', { rfqId: rfq.id, vendorId, version, lines: [{ itemId: made.itemId, ratePaise, gstRateBp: 1800 }] })
    return { rfqId: rfq.id as string, quote }
  }

  it('compares totals with GST and wants a reason for anything but the lowest', async () => {
    const { rfqId, quote } = await asked()
    await quote('v1', 40_000)
    await quote('v2', 50_000)
    const { rfq, quotes } = await call(rfqs.procRfqGet, 'buy@x.com', { id: rfqId })
    expect(quotes.map((row: any) => [row.vendorId, row.totalPaise, row.lowest])).toEqual([['v1', 118_000, true], ['v2', 147_500, false]])
    const select = (reason?: string) => call(rfqs.procRfqSelect, 'buy@x.com', { id: rfqId, version: rfq.version, quoteId: `${rfqId}_v2`, reason })
    await expect(select()).rejects.toMatchObject({ code: 'invalid-argument' })
    await select('delivers this week')
    expect(doc(`rfqs/${rfqId}`)).toMatchObject({ status: 'awarded', selection: { vendorId: 'v2', reason: 'delivers this week', by: 'buy@x.com', lowestPaise: 118_000 } })
    await expect(quote('v1', 1, 1)).rejects.toMatchObject({ code: 'failed-precondition' })
  })

  it('marks a late quote, keeps revisions and refuses a vendor not asked', async () => {
    const { rfqId, quote } = await asked('2020-01-01')
    await quote('v1', 40_000)
    await quote('v1', 39_000, 1)
    expect(doc(`quotes/${rfqId}_v1`)).toMatchObject({ late: true, version: 2, revisions: [{ totalPaise: 118_000 }] })
    await expect(quote('v3', 1)).rejects.toMatchObject({ code: 'failed-precondition' })
  })
})

describe('purchase orders', () => {
  const order = (made: { id: string; itemId: string }, extra: object = {}, line: object = {}) =>
    call(orders.procOrderSave, 'buy@x.com', { requisitionId: made.id, vendorId: 'v1', deliveryDate: '2027-02-01', lines: [{ itemId: made.itemId, qty: 2.5, ratePaise: 40_000, gstRateBp: 1800, ...line }], ...extra })
  const approve = async (id: string, version: number) => {
    const { approvalId } = await call(orders.procOrderSubmit, 'buy@x.com', { id, version })
    await call(crmApprovalDecide, 'adm@x.com', { id: approvalId, decision: 'approve', note: 'ok' })
  }

  it('need an approved requisition and stay within it, across orders', async () => {
    await expect(order(await requisition())).rejects.toMatchObject({ code: 'failed-precondition' })
    const made = await approved()
    await expect(order(made, {}, { qty: 2.501 })).rejects.toThrow(/More Cement/)
    await expect(order(made, {}, { ratePaise: 40_001 })).rejects.toThrow(/amount/)
    await order(made, {}, { qty: 2 })
    await expect(order(made, {}, { qty: 1 })).rejects.toThrow(/More Cement/)
    put('procurement_settings/main', { buyRoles: ['purchase'], qtyTolerancePct: 20, amountTolerancePct: 20, version: 2 })
    await expect(order(made, {}, { qty: 1 })).resolves.toMatchObject({ status: 'draft' })
  })

  it('keep every revision and need approval again when the vendor or amount changes', async () => {
    const made = await approved()
    const { id, number } = await order(made)
    expect(number).toMatch(/PO/)
    await approve(id, 1)
    expect(doc(`purchase_orders/${id}`)).toMatchObject({ status: 'approved', totalPaise: 118_000 })
    expect(await order(made, { id, version: 3, deliveryDate: '2027-03-01' })).toMatchObject({ status: 'approved' })
    expect(await order(made, { id, version: 4, vendorId: 'v2' })).toMatchObject({ status: 'draft' })
    const { rows } = await call(orders.procOrderVersions, 'buy@x.com', { id })
    expect(rows.map((row: any) => [row.revision, row.vendorId])).toEqual([[1, 'v1'], [2, 'v1'], [3, 'v2']])
    expect(doc(`purchase_orders/${id}/versions/3`)).toMatchObject({ vendorId: 'v2' })
    await expect(call(reqs.procRequisitionCancel, 'buy@x.com', { id: made.id, version: 3, reason: 'r' })).rejects.toMatchObject({ code: 'failed-precondition' })
    await call(orders.procOrderCancel, 'buy@x.com', { id, version: 5, reason: 'not needed' })
    await expect(order(made, { id, version: 6 })).rejects.toMatchObject({ code: 'failed-precondition' })
  })

  it('go to the vendor chosen in the quote request, when one is named', async () => {
    const made = await approved()
    put('rfqs/r1', { requisitionId: made.id, status: 'awarded', selection: { vendorId: 'v2' } })
    await expect(order(made, { rfqId: 'r1' })).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(order(made, { rfqId: 'r1', vendorId: 'v2' })).resolves.toMatchObject({ status: 'draft' })
  })
})

describe('approval bands that name a project, company or category', () => {
  const step = (role: string) => [{ kind: 'role' as const, role }]
  const settings = sanitizeApprovals({ chains: { 'purchase-order': [
    { upTo: null, steps: step('admin') },
    { upTo: 1000, steps: step('manager'), projectId: 'P1' },
    { upTo: null, steps: step('accounts'), categoryId: 'steel' },
    { upTo: null, steps: step('director'), entityId: 'e2' },
    { upTo: null, steps: step('nobody'), projectId: 7 },
  ] } })
  const roles = (subject: Record<string, unknown>, amount = 500) => buildSteps('purchase-order', amount, settings, { email: 'buy@x.com' }, subject).map(row => (row.approver as any).role)

  it('takes the closest matching band, else the unnamed ones', () => {
    expect(roles({})).toEqual(['admin'])
    expect(roles({ projectId: 'P1', entityId: 'e2' })).toEqual(['manager'])
    expect(roles({ projectId: 'P1', entityId: 'e2' }, 2000)).toEqual(['director'])
    expect(roles({ projectId: 'P2' })).toEqual(['admin'])
  })

  it('asks the approvers of every category on the subject', () => {
    expect(roles({ categoryIds: ['cement', 'steel'] })).toEqual(['admin', 'accounts'])
    expect(roles({ categoryIds: ['steel'] })).toEqual(['accounts'])
  })
})

describe('goods receipts and stores', () => {
  const ordered = async () => {
    put('procurement_settings/main', { buyRoles: ['purchase'], requestRoles: ['engineer'], storeRoles: ['store'], version: 1 })
    put('allowlist/sto@x.com', { role: 'store' })
    put('shared_documents/access', { doc: { users: [['adm', 'admin'], ['buy', 'purchase'], ['site', 'engineer'], ['sto', 'store']].map(([name, roleId]) => ({ email: `${name}@x.com`, name, roleId, status: 'Active' })) } })
    const made = await approved()
    const { id } = await call(orders.procOrderSave, 'buy@x.com', { requisitionId: made.id, vendorId: 'v1', deliveryDate: '2027-02-01', lines: [{ itemId: made.itemId, qty: 2.5, ratePaise: 40_000, gstRateBp: 1800 }] })
    const { approvalId } = await call(orders.procOrderSubmit, 'buy@x.com', { id, version: 1 })
    await call(crmApprovalDecide, 'adm@x.com', { id: approvalId, decision: 'approve', note: 'ok' })
    return { orderId: id as string, itemId: made.itemId }
  }
  const receive = (at: { orderId: string; itemId: string }, qty: number) =>
    call(grns.procGrnSave, 'sto@x.com', { orderId: at.orderId, storeId: 'main', receivedOn: '2026-01-05', lines: [{ itemId: at.itemId, qty }] })
  const held = (itemId: string) => doc(`stock_levels/main_${itemId}`)
  const issue = (itemId: string, qty: number) => call(stock.procStockIssue, 'sto@x.com', { storeId: 'main', projectId: 'Sterlitee Heights', issuedTo: 'Ravi', date: '2026-01-06', lines: [{ itemId, qty }] })

  it('put only accepted goods into stock and never take more than ordered', async () => {
    const at = await ordered()
    await expect(receive(at, 2.6)).rejects.toThrow(/than was ordered/)
    const first = await receive(at, 2)
    await expect(receive(at, 1)).rejects.toThrow(/than was ordered/)
    expect(held(at.itemId)).toBeUndefined()
    const line = { itemId: at.itemId, acceptedQty: 1.5 }
    await expect(call(grns.procGrnInspect, 'sto@x.com', { id: first.id, version: 1, lines: [line] })).rejects.toThrow(/rejected/)
    await call(grns.procGrnInspect, 'sto@x.com', { id: first.id, version: 1, lines: [{ ...line, reason: 'torn bags' }] })
    expect(held(at.itemId).qty).toBe(1.5)
    await receive(at, 1)
    await expect(call(orders.procOrderCancel, 'buy@x.com', { id: at.orderId, version: 3, reason: 'r' })).rejects.toThrow(/received/)
  })

  it('never go below zero, reverse by a new move and warn once at the reorder level', async () => {
    const at = await ordered()
    const made = await receive(at, 2.5)
    await call(grns.procGrnInspect, 'sto@x.com', { id: made.id, version: 1, lines: [{ itemId: at.itemId, acceptedQty: 2.5 }] })
    await call(stock.procReorderSet, 'sto@x.com', { storeId: 'main', itemId: at.itemId, reorderQty: 1 })
    await expect(issue(at.itemId, 3)).rejects.toThrow(/Not enough/)
    const { moveIds } = await issue(at.itemId, 2)
    expect(held(at.itemId)).toMatchObject({ qty: 0.5, low: true })
    const warnings = () => [...fake.current!.docs.keys()].filter(key => key.startsWith('notifications/stock-low'))
    expect(warnings()).toHaveLength(2)
    await issue(at.itemId, 0.5)
    expect(warnings()).toHaveLength(2)
    await expect(call(grns.procGrnCancel, 'sto@x.com', { id: made.id, version: 2, reason: 'r' })).rejects.toThrow(/Not enough/)
    await call(stock.procStockReverse, 'sto@x.com', { moveId: moveIds[0], reason: 'returned' })
    await expect(call(stock.procStockReverse, 'sto@x.com', { moveId: moveIds[0], reason: 'again' })).rejects.toThrow(/already/)
    expect(held(at.itemId).qty).toBe(2)
    expect(doc(`stock_moves/${moveIds[0]}`).qty).toBe(-2)
  })
})

describe('procurement approvals and limits', () => {
  const draft = async (made: { id: string; itemId: string }, qty: number, extra: object = {}) =>
    (await call(orders.procOrderSave, 'buy@x.com', { requisitionId: made.id, vendorId: 'v1', deliveryDate: '2027-02-01', lines: [{ itemId: made.itemId, qty, ratePaise: 40_000, gstRateBp: 0 }], ...extra })).id as string
  const submit = async (id: string, version = 1) => (await call(orders.procOrderSubmit, 'buy@x.com', { id, version })).approvalId as string
  // The first write of approvalId fails, as when the store is briefly unavailable.
  const failOnce = () => {
    const { db } = fake.current!
    const plain = db.doc
    let failed = false
    db.doc = path => {
      const ref = plain(path)
      return { ...ref, update: async data => { if ('approvalId' in data && !failed) { failed = true; throw new Error('unavailable') } return ref.update(data) } }
    }
  }

  it('close the request left open by a failed submit instead of reusing it for a changed requisition', async () => {
    const made = await requisition()
    failOnce()
    await expect(call(reqs.procRequisitionSubmit, 'site@x.com', { id: made.id, version: 1 })).rejects.toThrow('unavailable')
    const stale = [...fake.current!.docs.keys()].find(key => key.startsWith('approvals/'))!
    await call(reqs.procRequisitionSave, 'site@x.com', { id: made.id, version: 2, projectId: 'Sterlitee Heights', neededBy: '2027-03-01', lines: [{ itemId: made.itemId, qty: 2.5, estRatePaise: 40_000 }] })
    const { approvalId } = await call(reqs.procRequisitionSubmit, 'site@x.com', { id: made.id, version: 3 })
    expect(`approvals/${approvalId}`).not.toBe(stale)
    expect(doc(stale).status).toBe('rejected')
    await expect(call(crmApprovalDecide, 'adm@x.com', { id: stale.split('/')[1], decision: 'approve', note: 'ok' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(doc(`requisitions/${made.id}`).status).toBe('pending-approval')
  })

  it('never let an amendment be blocked by the size of its history', async () => {
    const made = await approved()
    const id = await draft(made, 1)
    for (let version = 1; version <= 60; version++) await draft(made, 1, { id, version })
    expect((await call(orders.procOrderVersions, 'buy@x.com', { id })).rows).toHaveLength(61)
    expect(doc(`purchase_orders/${id}`).versions).toBeUndefined()
  })

  it('choose the band on all live orders of the requisition and show both amounts', async () => {
    put('shared_documents/crm_settings', { doc: { approvals: { chains: { 'purchase-order': [{ upTo: 60_000, steps: [{ kind: 'role', role: 'executive' }] }, { upTo: null, steps: [{ kind: 'role', role: 'admin' }] }] } } } })
    const made = await approved()
    const first = await draft(made, 1)
    expect(doc(`approvals/${await submit(first)}`)).toMatchObject({ amount: 40_000, approverRoles: ['executive'] })
    const approvalId = await submit(await draft(made, 1))
    expect(doc(`approvals/${approvalId}`)).toMatchObject({ amount: 40_000, approverRoles: ['admin'] })
    expect(doc(`approvals/${approvalId}`).log[0].note).toContain('all orders on this requisition: Rs 800.00')
  })

  it('refuse a tolerance that is not a number from 0 to 100', async () => {
    for (const qtyTolerancePct of [-1, 101, '5', NaN, null]) await expect(call(reqs.procSettingsSave, 'adm@x.com', { version: 1, qtyTolerancePct })).rejects.toThrow(/from 0 to 100/)
    await expect(call(reqs.procSettingsSave, 'adm@x.com', { version: 1, amountTolerancePct: 100 })).resolves.toMatchObject({ version: 2 })
  })
})

describe('adjustments and transfers', () => {
  const stores = () => put('procurement_settings/main', { storeRoles: ['store'], stores: [{ id: 'main', label: 'Main store' }, { id: 'site', label: 'Site store' }], version: 1 })
  const adjust = (countedQty: number, expectedQty: number, retryKey: string, itemId: string) => call(stock.procStockAdjust, 'adm@x.com', { retryKey, storeId: 'main', itemId, countedQty, expectedQty, reason: 'count' })
  const level = (store: string, itemId: string) => doc(`stock_levels/${store}_${itemId}`)?.qty

  it('change stock once per retry key, and move both sides together', async () => {
    stores()
    const itemId = await call(reqs.procItemSave, 'adm@x.com', { name: 'Cement', categoryId: 'civil', unitId: 'bag' }).then(made => made.id as string)
    await adjust(10, 0, 'k1', itemId)
    await adjust(10, 0, 'k1', itemId)
    expect(level('main', itemId)).toBe(10)
    await expect(adjust(12, 10, 'k1', itemId)).rejects.toMatchObject({ code: 'already-exists' })
    await expect(adjust(12, 9, 'k2', itemId)).rejects.toMatchObject({ code: 'aborted' })
    const move = (qty: number, retryKey: string) => call(stock.procStockTransfer, 'adm@x.com', { retryKey, fromStoreId: 'main', toStoreId: 'site', date: '2026-01-06', lines: [{ itemId, qty }] })
    await expect(move(11, 't1')).rejects.toThrow(/Not enough/)
    expect(level('site', itemId)).toBeUndefined()
    await move(4, 't2')
    await move(4, 't2')
    expect([level('main', itemId), level('site', itemId)]).toEqual([6, 4])
  })
})

describe('bills matched to an order and its receipts', () => {
  const goods = async (accepted = 2.5) => {
    const made = await approved()
    const { id: poId } = await call(orders.procOrderSave, 'buy@x.com', { requisitionId: made.id, vendorId: 'v1', deliveryDate: '2027-02-01', lines: [{ itemId: made.itemId, qty: 2.5, ratePaise: 40_000, gstRateBp: 1800 }] })
    const { approvalId } = await call(orders.procOrderSubmit, 'buy@x.com', { id: poId, version: 1 })
    await call(crmApprovalDecide, 'adm@x.com', { id: approvalId, decision: 'approve', note: 'ok' })
    const { id: grnId } = await call(grns.procGrnSave, 'adm@x.com', { orderId: poId, storeId: 'main', receivedOn: '2026-01-05', lines: [{ itemId: made.itemId, qty: 2.5 }] })
    await call(grns.procGrnInspect, 'adm@x.com', { id: grnId, version: 1, lines: [{ itemId: made.itemId, acceptedQty: accepted, reason: 'r' }] })
    return { poId: poId as string, grnId: grnId as string, itemId: made.itemId }
  }
  const bill = (extra: object = {}, no = 'B1') => call(billCreate, 'adm@x.com', {
    kind: 'bill', projectId: 'Sterlitee Heights', vendorId: 'v1', vendorBillNo: no, billDate: '2026-01-05', departmentId: 'Construction', headId: 'Materials', taxable: '1000.00', gstRateBp: 1800, ...extra,
  })
  const pay = (billId: string) => call(vendorPaymentRequest, 'adm@x.com', { vendorId: 'v1', allocations: [{ billId, amount: '1.00' }] })

  it('pass when within the accepted goods, and release the receipt on cancel', async () => {
    const { poId, grnId } = await goods()
    const made = await bill({ poId, grnIds: [grnId] })
    expect(made).toMatchObject({ matchStatus: 'matched', matchReasons: [] })
    expect(made.hold).toBeUndefined()
    await expect(call(grns.procGrnCancel, 'adm@x.com', { id: grnId, version: 2, reason: 'r' })).rejects.toThrow(/billed/)
    const second = await bill({ poId, grnIds: [grnId] }, 'B2')
    expect(second.holdReason).toContain('A goods receipt is already billed')
    // The receipt passes to the other bill naming it, and is free only when that one goes too.
    await call(billCancel, 'adm@x.com', { id: made.id, reason: 'r' })
    expect(doc(`grns/${grnId}`).billId).toBe(second.id)
    await call(billCancel, 'adm@x.com', { id: second.id, reason: 'r' })
    expect(doc(`grns/${grnId}`).billId).toBe('')
  })

  it('are held when short of the goods received', async () => {
    const { poId, grnId } = await goods()
    expect(await bill({ poId, grnIds: [grnId], taxable: '900.00' })).toMatchObject({ hold: true, holdReason: 'The amount is less than the goods received' })
  })

  it('are held on a mismatch, unpayable until released by approval', async () => {
    const { poId, grnId } = await goods(2)
    const made = await bill({ poId, grnIds: [grnId] })
    expect(made).toMatchObject({ status: 'open', hold: true, matchStatus: 'mismatch' })
    await expect(pay(made.id)).rejects.toThrow(/on hold/)
    const { approvalId } = await call(held.billReleaseRequest, 'adm@x.com', { id: made.id, reason: 'agreed' })
    await call(crmApprovalDecide, 'adm@x.com', { id: approvalId, decision: 'approve', note: 'ok' })
    expect(doc(`crm_bills/${made.id}`)).toMatchObject({ hold: false, releasedBy: 'adm@x.com' })
    await expect(pay(made.id)).resolves.toBeTruthy()
  })

  it('match again when a later receipt covers them', async () => {
    const { poId, grnId, itemId } = await goods(2)
    const made = await bill({ poId, grnIds: [grnId] })
    expect((await call(held.billHeldList, 'adm@x.com')).rows).toMatchObject([{ id: made.id, hasOrder: true, holdReason: expect.stringMatching(/.+/), receipts: [] }])
    await expect(call(held.billHeldList, 'nobody@x.com')).rejects.toThrow()
    const { id: later } = await call(grns.procGrnSave, 'adm@x.com', { orderId: poId, storeId: 'main', receivedOn: '2026-01-06', lines: [{ itemId, qty: 0.5 }] })
    await call(grns.procGrnInspect, 'adm@x.com', { id: later, version: 1, lines: [{ itemId, acceptedQty: 0.5 }] })
    expect(await call(held.billRematch, 'adm@x.com', { id: made.id, grnIds: [later] })).toMatchObject({ hold: false, matchReasons: [] })
    expect((await call(held.billHeldList, 'adm@x.com')).rows).toEqual([])
  })

  it('need an order for the kinds the admin lists, and warn of or hold a duplicate', async () => {
    const first = await bill()
    expect(Object.keys(first).sort()).toEqual(['id', 'number', 'overBudget', 'status'])
    const second = await bill({}, 'B2')
    expect(second.warning).toMatch(/same date and total/)
    expect(second.hold).toBeUndefined()
    put('procurement_settings/main', { holdDuplicates: true, version: 1 })
    expect((await bill({}, 'B3')).hold).toBe(true)
    put('procurement_settings/main', { poRequiredKinds: ['bill'], version: 1 })
    await expect(bill({}, 'B4')).rejects.toThrow(/purchase order is needed/)
  })
})

describe('vendor KYC', () => {
  const vendor = () => put('crm_vendors/v1', { name: 'v1', state: 'Telangana', pan: 'ABCDE1234F', gstin: '' })
  const bank = (version: number, account?: string) => call(kyc.procVendorKycSave, 'buy@x.com', { vendorId: 'v1', version, bank: { holder: 'V One', bankName: 'HDFC', ifsc: 'hdfc0001234', account } })
  const list = async () => (await call(kyc.procVendorList, 'buy@x.com')).rows.find((row: any) => row.id === 'v1')
  const approve = async (version: number) => {
    const { approvalId } = await call(kyc.procVendorKycSubmit, 'buy@x.com', { vendorId: 'v1', version })
    await call(crmApprovalDecide, 'adm@x.com', { id: approvalId, decision: 'approve', note: 'ok' })
  }
  const order = (made: { id: string; itemId: string }, extra: object = {}) =>
    call(orders.procOrderSave, 'buy@x.com', { requisitionId: made.id, vendorId: 'v1', deliveryDate: '2027-02-01', lines: [{ itemId: made.itemId, qty: 1, ratePaise: 40_000 }], ...extra })

  it('masks the account, and needs approval again when the bank or an id changes', async () => {
    vendor()
    expect((await list()).kycState).toBe('not-checked')
    await bank(0, '123456789012')
    expect(await list()).toMatchObject({ kycState: 'draft', bank: { account: '••••9012', ifsc: 'HDFC0001234' } })
    await approve(1)
    expect((await list()).kycState).toBe('approved')
    expect(doc('crm_vendors/v1')).toMatchObject({ bankName: 'HDFC', bankLast4: '9012' })
    await bank(3)
    expect((await list()).kycState).toBe('approved')
    await bank(4, '999999999999')
    expect((await list()).kycState).toBe('draft')
    await approve(5)
    put('crm_vendors/v1', { ...doc('crm_vendors/v1'), pan: 'ZZZZZ1234Z' })
    expect((await list()).kycState).toBe('changed')
  })

  it('leaves unchecked vendors usable until the admin requires KYC for new orders', async () => {
    vendor()
    const made = await approved()
    const { id } = await order(made)
    put('procurement_settings/main', { buyRoles: ['purchase'], requireVendorKyc: true, version: 1 })
    await expect(order(made)).rejects.toThrow(/approved KYC/)
    await expect(order(made, { id, version: 1 })).resolves.toMatchObject({ status: 'draft' })
    await expect(call(orders.procOrderSubmit, 'buy@x.com', { id, version: 2 })).rejects.toThrow(/approved KYC/)
    await bank(0, '123456789012')
    await approve(1)
    await expect(call(orders.procOrderSubmit, 'buy@x.com', { id, version: 2 })).resolves.toBeTruthy()
  })
})

describe('price history and vendor performance', () => {
  it('points out a rate above the last approved one and totals what was accepted', async () => {
    const made = await approved()
    const save = (ratePaise: number) => call(orders.procOrderSave, 'buy@x.com', { requisitionId: made.id, vendorId: 'v1', deliveryDate: '2026-01-01', lines: [{ itemId: made.itemId, qty: 0.5, ratePaise }] })
    const first = await save(30_000)
    expect(first.priceAlerts).toEqual([])
    const { approvalId } = await call(orders.procOrderSubmit, 'buy@x.com', { id: first.id, version: 1 })
    await call(crmApprovalDecide, 'adm@x.com', { id: approvalId, decision: 'approve', note: 'ok' })
    expect((await save(31_500)).priceAlerts).toEqual([])
    expect((await save(33_000)).priceAlerts).toMatchObject([{ lastPaise: 30_000, upPct: 10 }])
    expect((await call(perf.procPriceHistory, 'buy@x.com', { itemId: made.itemId })).rows).toMatchObject([{ ratePaise: 30_000, vendorId: 'v1' }])
    const { id: grnId } = await call(grns.procGrnSave, 'adm@x.com', { orderId: first.id, storeId: 'main', receivedOn: '2026-01-05', lines: [{ itemId: made.itemId, qty: 0.5 }] })
    await call(grns.procGrnInspect, 'adm@x.com', { id: grnId, version: 1, lines: [{ itemId: made.itemId, acceptedQty: 0.25, reason: 'r' }] })
    expect((await call(perf.procVendorPerformance, 'buy@x.com')).rows).toEqual([expect.objectContaining({ vendorId: 'v1', orders: 1, receivedPaise: 15_000, acceptedPaise: 7_500, receipts: 1, onTime: 0, overdue: 1 })])
  })
})

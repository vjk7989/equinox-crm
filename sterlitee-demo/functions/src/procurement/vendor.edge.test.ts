import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authed, createFake } from '../phase4/testKit'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('../phase4/testKit').createFake> }))
vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async original => ({ ...(await original<object>()), getFirestore: () => fake.current!.db }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (first: unknown, second?: unknown) => second ?? first }
})

const kyc = await import('./vendorKyc')
const reqs = await import('./requisitions')
const orders = await import('./orders')
const { procPriceHistory, procVendorPerformance } = await import('./performance')
const { priceAlerts, priceHistory } = await import('./priceLib')
const { vendorPerformance } = await import('./performanceLib')
const { crmApprovalDecide } = await import('../crmApprovals')

const raw = (fn: unknown, request: unknown) => (fn as (request: unknown) => Promise<any>)(request)
const call = (fn: unknown, email: string, data: unknown = {}) => raw(fn, { auth: authed(email), data })
const doc = (path: string) => fake.current!.docs.get(path) as any
const put = (path: string, data: object) => fake.current!.docs.set(path, data as never)
const patch = (path: string, data: object) => put(path, { ...doc(path), ...data })
const code = (value: string) => ({ code: value })
const REFUSED = code('failed-precondition')
const BAD = code('invalid-argument')
const DENIED = code('permission-denied')
const buyer = 'buy@x.com'
const ACCOUNT = '987650001234'
const PAN = 'AAAPL1234C'
const BANK = { holder: 'Vendor One', bankName: 'Test Bank', account: ACCOUNT, ifsc: 'TEST0123456' }
const settings = (extra: object = {}) => put('procurement_settings/main', { buyRoles: ['purchase'], requestRoles: ['engineer'], viewRoles: ['viewer'], storeRoles: ['store'], version: 1, ...extra })

beforeEach(() => {
  fake.current = createFake()
  const users = [['adm', 'admin'], ['buy', 'purchase'], ['site', 'engineer'], ['look', 'viewer'], ['exe', 'executive']]
  for (const [name, role] of users) put(`allowlist/${name}@x.com`, { role })
  put('shared_documents/access', { doc: { users: users.map(([name, roleId]) => ({ email: `${name}@x.com`, name, roleId, status: 'Active' })) } })
  settings()
  for (const id of ['v1', 'v2']) put(`crm_vendors/${id}`, { name: id, state: '', pan: PAN, gstin: '', archived: false, bankName: '', bankLast4: '' })
  put('proc_items/cement', { name: 'Cement', categoryId: 'civil', unitId: 'nos', active: true, version: 1 })
})
afterEach(() => void vi.useRealTimers())

const kycOf = (id = 'v1') => doc(`vendor_kyc/${id}`)
const save = (extra: object = {}, id = 'v1') => call(kyc.procVendorKycSave, buyer, { vendorId: id, version: kycOf(id)?.version, bank: { ...BANK, ...extra } })
const submit = async (id = 'v1') => (await call(kyc.procVendorKycSubmit, buyer, { vendorId: id, version: kycOf(id)?.version })).approvalId as string
const decide = (id: string, decision = 'approve') => call(crmApprovalDecide, 'adm@x.com', { id, decision, note: 'ok' })
const approveKyc = async (id = 'v1') => { await save({}, id); await decide(await submit(id)) }
const addFile = (extra: object = {}) => call(kyc.procVendorFileAdd, buyer, { vendorId: 'v1', version: kycOf()?.version, docType: DOC, name: 'pan.pdf', path: 'vendors/v1/pan.pdf', ...extra })
const listed = async (by = buyer) => (await call(kyc.procVendorList, by)).rows
const stateOf = async (id = 'v1') => (await listed()).find((row: any) => row.id === id).kycState
const { sanitizeProcSettings } = await import('./procLib')
const DOC = sanitizeProcSettings({}).kycDocs[0].id

describe('vendor bank details', () => {
  it('show only the last four digits in every list, answer, history, approval and notice', async () => {
    const answers = [await save(), await addFile()]
    const approvalId = await submit()
    answers.push(approvalId, await decide(approvalId), await save({ holder: 'New Holder' }))
    for (const who of ['adm@x.com', buyer, 'site@x.com', 'look@x.com']) answers.push(await call(kyc.procVendorList, who))
    expect(JSON.stringify(answers)).not.toContain(ACCOUNT)
    expect((await listed(buyer))[0].bank.account).toBe('••••1234')
    expect((await listed('look@x.com'))[0]).not.toHaveProperty('bank')
    for (const [path, data] of fake.current!.docs) {
      const { bank: _bank, ...rest } = data as any
      expect(JSON.stringify(path.startsWith('vendor_kyc/') ? rest : data), path).not.toContain(ACCOUNT)
    }
    expect((await call(reqs.procList, 'look@x.com', { kind: 'order' })).rows).toEqual([])
  })
  it('are never repeated in an error', async () => {
    await save()
    const errors = [save({ account: `${ACCOUNT}x` }), save({ ifsc: 'bad' }), save({ holder: '' }), call(kyc.procVendorKycSave, buyer, { vendorId: 'v1', version: 9, bank: BANK }), call(kyc.procVendorKycSave, 'look@x.com', { vendorId: 'v1', bank: BANK }), save({}, 'none')]
    for (const error of await Promise.all(errors.map(row => row.then(() => null, caught => caught)))) {
      expect(error).toBeInstanceOf(Error)
      expect(`${error.message}${JSON.stringify(error)}`).not.toMatch(/98765/)
    }
  })
  it('name files only to buyers', async () => {
    await save()
    await addFile()
    expect((await listed())[0].files).toHaveLength(1)
    for (const who of ['site@x.com', 'look@x.com']) expect((await listed(who))[0].files).toEqual([])
  })
  it('keep the stored account when none is typed, and refuse a first save without one', async () => {
    await expect(save({ account: '' })).rejects.toMatchObject(BAD)
    await save()
    await save({ account: '', bankName: 'Other Bank' })
    expect(kycOf().bank).toEqual({ ...BANK, bankName: 'Other Bank' })
    await expect(save({ account: '••••1234' })).rejects.toMatchObject(BAD)
  })
  it.each(['12345', '1'.repeat(21), '12-3456', '１２３４５６'])('refuse account %s', async account => expect(save({ account })).rejects.toMatchObject(BAD))
  it('accept 6 and 20 digits, spaces between, and a small-letter IFSC', async () => {
    await save({ account: '123456' })
    await save({ account: '1'.repeat(20) })
    await save({ account: '9876 5000 1234', ifsc: 'test0123456' })
    expect(kycOf().bank).toEqual(BANK)
  })
  it('refuse files outside the vendor folder or of an unknown kind', async () => {
    for (const extra of [{ path: 'vendors/v2/a.pdf' }, { path: 'vendors/v1/../v2/a.pdf' }, { path: 'vendors/v1/' }, { path: 'vendors/v10/a.pdf' }, { docType: 'nope' }, { name: '' }]) await expect(addFile(extra)).rejects.toMatchObject(BAD)
  })
  it('are closed to staff who do not buy, signed-out and portal callers', async () => {
    for (const fn of [kyc.procVendorKycSave, kyc.procVendorFileAdd, kyc.procVendorKycSubmit, kyc.procVendorList]) {
      await expect(call(fn, 'exe@x.com')).rejects.toMatchObject(DENIED)
      if (fn !== kyc.procVendorList) await expect(call(fn, 'look@x.com')).rejects.toMatchObject(DENIED)
      await expect(raw(fn, { data: {} })).rejects.toMatchObject(code('unauthenticated'))
      await expect(raw(fn, { auth: authed('adm@x.com', { portalPartnerId: 'p' }), data: {} })).rejects.toMatchObject(DENIED)
    }
  })
})

describe('KYC approval', () => {
  it('stands until something that was checked changes', async () => {
    await approveKyc()
    expect(await stateOf()).toBe('approved')
    expect(doc('crm_vendors/v1')).toMatchObject({ bankName: 'Test Bank', bankLast4: '1234' })
    await save({ account: '' })
    expect(await stateOf()).toBe('approved')
    await expect(submit()).rejects.toMatchObject(REFUSED)
  })
  it.each([['account with the same last digits', { account: '111100001234' }], ['IFSC', { ifsc: 'TEST0999999' }], ['holder', { holder: 'Someone Else' }], ['bank', { bankName: 'Other' }]])('is asked again after a new %s', async (_what, change) => {
    await approveKyc()
    await save(change)
    expect(await stateOf()).toBe('draft')
    await decide(await submit())
    expect(await stateOf()).toBe('approved')
  })
  it.each([['pan', 'AAAPL9999C'], ['gstin', `36${PAN}1Z5`], ['bankLast4', '9999'], ['bankName', 'Edited']])('is asked again after the vendor %s is edited elsewhere', async (key, value) => {
    await approveKyc()
    patch('crm_vendors/v1', { [key]: value })
    expect(await stateOf()).toBe('changed')
    await decide(await submit())
    expect(await stateOf()).toBe('approved')
  })
  it('is refused when the vendor changed or was archived while it waited', async () => {
    await save()
    const approvalId = await submit()
    await expect(save({ holder: 'x' })).rejects.toMatchObject(REFUSED)
    patch('crm_vendors/v1', { pan: 'AAAPL9999C' })
    await expect(decide(approvalId)).rejects.toMatchObject(REFUSED)
    patch('crm_vendors/v1', { pan: PAN, archived: true })
    await expect(decide(approvalId)).rejects.toMatchObject(REFUSED)
    await decide(approvalId, 'reject')
    expect(kycOf().status).toBe('rejected')
    expect(doc('crm_vendors/v1').bankLast4).toBe('')
  })
  it('needs a bank, a PAN and a GSTIN that belongs to it', async () => {
    await expect(submit()).rejects.toMatchObject(REFUSED)
    await save()
    for (const change of [{ pan: '' }, { pan: PAN, gstin: '36ZZZPL1234C1Z5' }]) {
      patch('crm_vendors/v1', change)
      await expect(submit()).rejects.toMatchObject(REFUSED)
    }
    expect(kycOf().status).toBe('draft')
  })
  it('refuses a stale save', async () => {
    await save()
    await expect(call(kyc.procVendorKycSave, buyer, { vendorId: 'v1', bank: BANK })).rejects.toMatchObject(code('aborted'))
  })
})

const requisition = async (qty = 10) => {
  const { id } = await call(reqs.procRequisitionSave, buyer, { projectId: 'Sterlitee Heights', neededBy: '2027-01-15', lines: [{ itemId: 'cement', qty, estRatePaise: 2000 }] })
  await decide((await call(reqs.procRequisitionSubmit, buyer, { id, version: 1 })).approvalId)
  return id as string
}
const order = async (requisitionId: string, extra: object = {}) => (await call(orders.procOrderSave, buyer, { requisitionId, vendorId: 'v1', deliveryDate: '2027-02-01', lines: [{ itemId: 'cement', qty: 1, ratePaise: 1000, gstRateBp: 0 }], ...extra })).id as string
const send = async (id: string) => (await call(orders.procOrderSubmit, buyer, { id, version: doc(`purchase_orders/${id}`).version })).approvalId as string
const amend = (requisitionId: string, id: string, extra: object = {}) => order(requisitionId, { id, version: doc(`purchase_orders/${id}`).version, ...extra })
const need = () => settings({ requireVendorKyc: true })

describe('when KYC becomes required', () => {
  it('a new order waits for it, and a draft made before cannot be sent', async () => {
    const requisitionId = await requisition()
    const draft = await order(requisitionId)
    need()
    await expect(order(requisitionId)).rejects.toMatchObject(REFUSED)
    await expect(send(draft)).rejects.toMatchObject(REFUSED)
    expect(doc(`purchase_orders/${draft}`).status).toBe('draft')
    await approveKyc()
    await expect(send(draft)).resolves.toBeTruthy()
  })
  it('an order already sent can still be approved', async () => {
    const id = await order(await requisition())
    const approvalId = await send(id)
    need()
    await decide(approvalId)
    expect(doc(`purchase_orders/${id}`).status).toBe('approved')
  })
  it('a vendor already in use can still have its order amended and approved again', async () => {
    const requisitionId = await requisition()
    const id = await order(requisitionId)
    await decide(await send(id))
    need()
    await amend(requisitionId, id, { deliveryDate: '2027-03-01' })
    expect(doc(`purchase_orders/${id}`).status).toBe('approved')
    await amend(requisitionId, id, { lines: [{ itemId: 'cement', qty: 2, ratePaise: 1000, gstRateBp: 0 }] })
    await decide(await send(id))
    expect(doc(`purchase_orders/${id}`).status).toBe('approved')
  })
  it('an order cannot move to a vendor without it, also when moved before the rule', async () => {
    const requisitionId = await requisition()
    const id = await order(requisitionId)
    await decide(await send(id))
    await amend(requisitionId, id, { vendorId: 'v2' })
    need()
    await expect(send(id)).rejects.toMatchObject(REFUSED)
  })
  it('nothing changes while it is off', async () => expect(send(await order(await requisition()))).resolves.toBeTruthy())
})

const past = (rate: number, extra: object = {}) => ({ number: 'PO-1', vendorId: 'v1', vendorName: 'V1', history: [{ at: '2026-01-01T00:00:00Z', by: 'a', action: 'approve revision 1' }], createdAt: '2025-12-01T00:00:00Z', lines: [{ itemId: 'cement', name: 'Cement', ratePaise: rate, gstRateBp: 0, qty: 1 }], ...extra }) as any
const alert = (rate: number, last: number, pct: number) => priceAlerts([{ itemId: 'cement', name: 'Cement', ratePaise: rate }], [past(last)], pct).length

describe('the price alert', () => {
  it('is silent at exactly the limit and speaks one paisa above', () => {
    for (const [rate, last, pct] of [[10_500, 10_000, 5], [10_000, 10_000, 0], [20_000, 10_000, 100], [11_250, 10_000, 12.5]]) expect([alert(rate, last, pct), alert(rate + 1, last, pct)]).toEqual([0, 1])
  })
  it('is silent at exactly the limit for any percentage with one decimal', () => {
    const wrong: string[] = []
    for (let tenths = 0; tenths <= 1000; tenths++) for (const last of [1000, 7000, 40_000, 123_000, 9_999_000]) {
      const limit = last * (1000 + tenths) / 1000
      if (alert(limit, last, tenths / 10) || !alert(limit + 1, last, tenths / 10)) wrong.push(`${last} +${tenths / 10}%`)
    }
    expect(wrong).toEqual([])
  })
  it('compares with the latest approval, not the latest order made', () => {
    const newer = past(2000, { number: 'PO-2', createdAt: '2025-01-01T00:00:00Z', history: [{ at: '2026-06-01T00:00:00Z', by: 'a', action: 'approve revision 3' }] })
    expect(priceHistory('cement', [newer, past(1000)]).map(row => row.ratePaise)).toEqual([1000, 2000])
    expect(priceAlerts([{ itemId: 'cement', name: 'Cement', ratePaise: 2200 }], [newer, past(1000)], 5)).toMatchObject([{ lastPaise: 2000, lastOrder: 'PO-2', upPct: 10 }])
    expect(priceAlerts([{ itemId: 'other', name: 'Other', ratePaise: 2200 }], [newer], 5)).toEqual([])
  })
  it('reaches the buyer and the approver, and ignores the order itself and unapproved ones', async () => {
    const requisitionId = await requisition()
    await decide(await send(await order(requisitionId)))
    await order(requisitionId, { lines: [{ itemId: 'cement', qty: 1, ratePaise: 1900, gstRateBp: 0 }] })
    const at = await order(requisitionId, { lines: [{ itemId: 'cement', qty: 1, ratePaise: 1050, gstRateBp: 0 }] })
    expect(doc(`purchase_orders/${at}`).priceAlerts).toEqual([])
    const above = await order(requisitionId, { lines: [{ itemId: 'cement', qty: 1, ratePaise: 1051, gstRateBp: 0 }] })
    expect(doc(`purchase_orders/${above}`).priceAlerts).toHaveLength(1)
    expect(doc(`approvals/${await send(above)}`).log[0].note).toContain('Cement up 5.1%')
  })
  it('is open to viewers only', async () => {
    for (const fn of [procPriceHistory, procVendorPerformance]) {
      await expect(call(fn, 'look@x.com', { itemId: 'cement' })).resolves.toEqual({ rows: [] })
      await expect(call(fn, 'exe@x.com', { itemId: 'cement' })).rejects.toMatchObject(DENIED)
      await expect(raw(fn, { data: { itemId: 'cement' } })).rejects.toMatchObject(code('unauthenticated'))
    }
  })
})

describe('vendor performance', () => {
  const po = (extra: object = {}) => ({ id: 'o', vendorId: 'v1', vendorName: 'V1', status: 'approved', deliveryDate: '2026-01-31', taxablePaise: 10_000, lines: [{ itemId: 'cement', qty: 10, ratePaise: 1000 }], ...extra }) as any
  const grn = (receivedQty: number, acceptedQty: number, extra: object = {}) => ({ orderId: 'o', status: 'inspected', receivedOn: '2026-01-31', lines: [{ itemId: 'cement', receivedQty, acceptedQty }], ...extra }) as any
  it('counts a delivery on the day as on time, and the order overdue only from the next day', () => {
    expect(vendorPerformance([po()], [grn(4, 3)], '2026-01-31')).toEqual([{ vendorId: 'v1', vendorName: 'V1', orders: 1, orderedPaise: 10_000, receivedPaise: 4000, acceptedPaise: 3000, receipts: 1, onTime: 1, overdue: 0 }])
    expect(vendorPerformance([po()], [grn(4, 3, { receivedOn: '2026-02-01' })], '2026-02-01')[0]).toMatchObject({ onTime: 0, overdue: 1 })
    expect(vendorPerformance([po()], [grn(10, 10)], '2026-02-01')[0].overdue).toBe(0)
  })
  it('ignores cancelled receipts, drafts and cancelled orders', () => {
    expect(vendorPerformance([po()], [grn(10, 10, { status: 'cancelled' })], '2026-01-01')[0]).toMatchObject({ receipts: 0, receivedPaise: 0 })
    expect(vendorPerformance([po({ status: 'draft' }), po({ status: 'cancelled' })], [], '2027-01-01')).toEqual([])
  })
  it('does not call a cancelled order overdue after its goods were all rejected', () => {
    expect(vendorPerformance([po({ status: 'cancelled' })], [grn(10, 0)], '2026-02-01')[0]?.overdue ?? 0).toBe(0)
  })
  it('turns over at midnight in India', async () => {
    put('purchase_orders/o', po({ history: [], createdAt: '2026-01-01T00:00:00Z' }))
    const overdue = async () => (await call(procVendorPerformance, 'look@x.com')).rows[0].overdue
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-31T18:29:59Z') })
    expect(await overdue()).toBe(0)
    vi.setSystemTime(new Date('2026-01-31T18:30:00Z'))
    expect(await overdue()).toBe(1)
  })
})

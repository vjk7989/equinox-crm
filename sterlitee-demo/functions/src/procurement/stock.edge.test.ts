import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authed, createFake } from '../phase4/testKit'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('../phase4/testKit').createFake> }))
vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async original => ({ ...(await original<object>()), getFirestore: () => fake.current!.db }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (first: unknown, second?: unknown) => second ?? first }
})

const reqs = await import('./requisitions')
const orders = await import('./orders')
const grns = await import('./grn')
const stock = await import('./stock')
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

const keeper = 'sto@x.com'

beforeEach(() => {
  fake.current = createFake()
  const users = [['adm', 'admin'], ['buy', 'purchase'], ['sto', 'store'], ['sto2', 'store'], ['look', 'viewer']]
  for (const [name, role] of users) put(`allowlist/${name}@x.com`, { role })
  put('shared_documents/access', { doc: { users: users.map(([name, roleId]) => ({ email: `${name}@x.com`, name, roleId, status: 'Active' })) } })
  put('procurement_settings/main', { buyRoles: ['purchase'], storeRoles: ['store'], viewRoles: ['viewer'], version: 1 })
  for (const vendor of ['v1', 'v2']) put(`crm_vendors/${vendor}`, { name: vendor, state: 'Telangana' })
  for (const id of ['cement', 'wire']) put(`proc_items/${id}`, { name: id, categoryId: 'civil', unitId: 'nos', gstRateBp: 0, active: true, version: 1 })
})
afterEach(() => void vi.useRealTimers())

const line = (qty: number, itemId = 'cement') => ({ itemId, qty, ratePaise: 1000 })
const saveOrder = (requisitionId: string, extra: object = {}) => call(orders.procOrderSave, buyer, { requisitionId, vendorId: 'v1', deliveryDate: '2027-02-01', lines: [line(10)], ...extra })
const decide = (id: string, decision = 'approve') => call(crmApprovalDecide, 'adm@x.com', { id, decision, note: 'ok' })
const versionOf = (path: string) => doc(path).version
const submitOrder = async (id: string) => (await call(orders.procOrderSubmit, buyer, { id, version: versionOf(`purchase_orders/${id}`) })).approvalId as string
const ordered = async (lines = [line(10)]) => {
  const { id: requisitionId } = await call(reqs.procRequisitionSave, buyer, { projectId: 'Sterlitee Heights', neededBy: '2027-01-15', lines: lines.map(({ itemId, qty, ratePaise }) => ({ itemId, qty, estRatePaise: ratePaise })) })
  await decide((await call(reqs.procRequisitionSubmit, buyer, { id: requisitionId, version: 1 })).approvalId)
  const { id: orderId } = await saveOrder(requisitionId, { lines })
  await decide(await submitOrder(orderId))
  return { requisitionId: requisitionId as string, orderId: orderId as string }
}
const receive = async (orderId: string, qty: unknown, extra: object = {}) => (await call(grns.procGrnSave, keeper, { orderId, storeId: 'main', receivedOn: '2026-01-05', lines: [{ itemId: 'cement', qty }], ...extra })).id as string
const inspect = (id: string, acceptedQty: unknown, extra: object = {}) => call(grns.procGrnInspect, keeper, { id, version: versionOf(`grns/${id}`), lines: [{ itemId: 'cement', acceptedQty, reason: 'torn' }], ...extra })
const cancelGrn = (id: string, version = versionOf(`grns/${id}`)) => call(grns.procGrnCancel, keeper, { id, version, reason: 'r' })
const issue = (qty: unknown, extra: object = {}) => call(stock.procStockIssue, keeper, { storeId: 'main', projectId: 'Sterlitee Heights', issuedTo: 'Site team', date: '2026-01-06', lines: [{ itemId: 'cement', qty }], ...extra })
const reverse = (moveId: string) => call(stock.procStockReverse, keeper, { moveId, reason: 'returned' })
const reorder = (reorderQty: unknown, version = 0) => call(stock.procReorderSet, keeper, { storeId: 'main', itemId: 'cement', reorderQty, version })
const held = (itemId = 'cement') => doc(`stock_levels/main_${itemId}`)?.qty
const moves = () => [...fake.current!.docs].filter(([path]) => path.startsWith('stock_moves/')).map(([, data]) => data as any)
const inStock = async (qty: number) => { const { orderId } = await ordered(); const id = await receive(orderId, qty); await inspect(id, qty); return { orderId, id } }
const notices = (to = '') => [...fake.current!.docs.keys()].filter(path => path.startsWith('notifications/stock-low') && path.endsWith(to))
const states = (results: PromiseSettledResult<unknown>[]) => results.map(row => row.status).sort()
// The level always equals the sum of its moves, in thousandths.
const balanced = () => expect(moves().reduce((sum, move) => sum + Math.round(move.qty * 1000), 0)).toBe(Math.round((held() ?? 0) * 1000))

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
      const result = await work({
        get: async (target: any) => { const found = await look(target); reads.push([target, print(found)]); await new Promise(done => setTimeout(done, 1)); return found },
        set: (ref: any, data: any) => writes.push(['set', ref, data]), update: (ref: any, data: any) => writes.push(['update', ref, data]), create: (ref: any, data: any) => writes.push(['create', ref, data]),
      })
      const now = reads.map(([target]) => (target.path ? { data: () => docs.get(target.path) } : { docs: target.filters ? [...docs].filter(([path, data]) => path.startsWith(`${target.name}/`) && target.filters.every(([field, , value]: any) => (data as any)[field] === value)).map(([path, data]) => ({ id: path.split('/').pop(), data: () => data })) : [] }))
      if (now.some((found, index) => print(found) !== reads[index][1])) { retries++; continue }
      for (const [kind, ref, data] of writes) docs.set(ref.path, structuredClone(kind === 'update' ? { ...docs.get(ref.path), ...data } : data))
      return result
    }
  }
  return () => retries
}

describe('who may use the stores', () => {
  const all = [grns.procGrnSave, grns.procGrnInspect, grns.procGrnCancel, stock.procStockIssue, stock.procStockReverse, stock.procReorderSet]
  it('refuses signed-out, portal, uninvited and other staff', async () => {
    for (const fn of all) {
      await expect(raw(fn, { data: {} })).rejects.toMatchObject(code('unauthenticated'))
      for (const portal of ['portalCustomerId', 'portalPartnerId']) await expect(raw(fn, { auth: authed(keeper, { [portal]: 'x' }), data: {} })).rejects.toMatchObject(DENIED)
      for (const who of ['who@x.com', 'look@x.com', buyer]) await expect(call(fn, who)).rejects.toMatchObject(DENIED)
    }
  })
  it('refuses exited and deactivated storekeepers', async () => {
    put('hr_employees/e', { email: 'STO@x.com', status: 'exited' })
    const access = doc('shared_documents/access')
    access.doc.users[3].status = 'Inactive'
    for (const fn of all) for (const who of [keeper, 'sto2@x.com']) await expect(call(fn, who)).rejects.toMatchObject(DENIED)
  })
  it('is admin only until roles are set', async () => {
    fake.current!.docs.delete('procurement_settings/main')
    for (const fn of all) await expect(call(fn, keeper)).rejects.toMatchObject(DENIED)
    await expect(call(stock.procReorderSet, 'adm@x.com', { storeId: 'main', itemId: 'cement', reorderQty: 1 })).resolves.toMatchObject({ version: 1 })
  })
})

describe('goods receipts', () => {
  it('need an approved order, a known store and a line on the order', async () => {
    const { requisitionId, orderId } = await ordered()
    await expect(receive('none', 1)).rejects.toMatchObject(REFUSED)
    await expect(receive(orderId, 1, { storeId: 'nowhere' })).rejects.toMatchObject(BAD)
    await expect(receive(orderId, 1, { lines: [{ itemId: 'wire', qty: 1 }] })).rejects.toMatchObject(REFUSED)
    await expect(receive(orderId, 1, { lines: [{ itemId: 'cement', qty: 1 }, { itemId: 'cement', qty: 1 }] })).rejects.toMatchObject(BAD)
    for (const lines of [[], null, 'x']) await expect(receive(orderId, 1, { lines })).rejects.toMatchObject(BAD)
    await saveOrder(requisitionId, { id: orderId, version: 3, lines: [line(9)] })
    await expect(receive(orderId, 1)).rejects.toMatchObject(REFUSED)
  })
  it.each([0, -1, NaN, 1.0001, '1', null])('refuse a received quantity of %s', async qty => expect(receive((await ordered()).orderId, qty)).rejects.toMatchObject(BAD))
  it('accept today in India and refuse tomorrow', async () => {
    const { orderId } = await ordered()
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-31T18:29:59Z') })
    await expect(receive(orderId, 1, { receivedOn: '2027-02-01' })).rejects.toMatchObject(BAD)
    vi.setSystemTime(new Date('2027-01-31T18:30:00Z'))
    await expect(receive(orderId, 1, { receivedOn: '2027-02-01' })).resolves.toBeTruthy()
  })
  it('put nothing into stock until inspected, then only what was accepted', async () => {
    const { orderId } = await ordered()
    const id = await receive(orderId, 10)
    expect(held()).toBeUndefined()
    await inspect(id, 6.5)
    expect(held()).toBe(6.5)
    expect(moves()).toEqual([expect.objectContaining({ kind: 'receipt', qty: 6.5 })])
    balanced()
  })
  it('that are wholly rejected add no stock and no move', async () => {
    await inspect(await receive((await ordered()).orderId, 10), 0)
    expect([held(), moves()]).toEqual([undefined, []])
  })
  it.each([-1, 10.001, NaN, '5', null, undefined])('refuse an accepted quantity of %s', async accepted => expect(inspect(await receive((await ordered()).orderId, 10), accepted)).rejects.toMatchObject(BAD))
  it('want a reason for a rejection and an answer for every line', async () => {
    const { orderId } = await ordered([line(10), line(4, 'wire')])
    const id = await receive(orderId, 0, { lines: [{ itemId: 'cement', qty: 10 }, { itemId: 'wire', qty: 4 }] })
    await expect(inspect(id, 10)).rejects.toMatchObject(BAD)
    const answer = (reason: string, second = 'wire') => inspect(id, 0, { lines: [{ itemId: 'cement', acceptedQty: 10 }, { itemId: second, acceptedQty: 3, reason }] })
    await expect(answer('  ')).rejects.toMatchObject(BAD)
    await expect(answer('bent', 'other')).rejects.toMatchObject(BAD)
    expect(moves()).toEqual([])
    await answer('bent')
    expect([held(), held('wire')]).toEqual([10, 3])
  })
  it('never pass the order, beyond its tolerance, over several receipts', async () => {
    const { orderId } = await ordered()
    await receive(orderId, 9.999)
    await expect(receive(orderId, 0.002)).rejects.toMatchObject(REFUSED)
    await receive(orderId, 0.001)
    patch('procurement_settings/main', { qtyTolerancePct: 5 })
    await expect(receive(orderId, 0.501)).rejects.toMatchObject(REFUSED)
    await expect(receive(orderId, 0.5)).resolves.toBeTruthy()
  })
  it('let rejected or cancelled goods be sent again, and no more', async () => {
    const { orderId } = await ordered()
    await inspect(await receive(orderId, 10), 7)
    await expect(receive(orderId, 3.001)).rejects.toMatchObject(REFUSED)
    const id = await receive(orderId, 3)
    await cancelGrn(id)
    await expect(receive(orderId, 3)).resolves.toBeTruthy()
  })
  it('do not count their own old quantity on an edit, and refuse a stale or inspected one', async () => {
    const { orderId } = await ordered()
    const id = await receive(orderId, 8)
    await receive(orderId, 10, { id, version: 1 })
    await expect(receive(orderId, 1, { id, version: 1 })).rejects.toMatchObject(code('aborted'))
    await inspect(id, 10)
    await expect(receive(orderId, 1, { id, version: 3 })).rejects.toMatchObject(REFUSED)
    expect(held()).toBe(10)
  })
  it('keep the challan number and note when an edit omits them', async () => {
    const { orderId } = await ordered()
    const id = await receive(orderId, 8, { challanNo: 'CH-7', note: 'wet bags' })
    await receive(orderId, 9, { id, version: 1 })
    expect(doc(`grns/${id}`)).toMatchObject({ challanNo: 'CH-7', note: 'wet bags' })
  })
  it('entered in parallel cannot together pass the order', async () => {
    const { orderId } = await ordered()
    const retries = serialisable()
    expect(states(await Promise.allSettled([receive(orderId, 6), receive(orderId, 6)]))).toEqual(['fulfilled', 'rejected'])
    expect(retries()).toBeGreaterThan(0)
  })
  it('inspected twice, or twice at once, enter stock once', async () => {
    const { orderId } = await ordered()
    const [one, two] = [await receive(orderId, 4), await receive(orderId, 6)]
    await inspect(one, 4)
    await expect(inspect(one, 4)).rejects.toMatchObject(REFUSED)
    serialisable()
    expect(states(await Promise.allSettled([inspect(two, 6), inspect(two, 6)]))).toEqual(['fulfilled', 'rejected'])
    expect([held(), moves().length]).toEqual([10, 2])
  })
  it('inspected at once for one item both add up', async () => {
    const { orderId } = await ordered()
    const [one, two] = [await receive(orderId, 0.1), await receive(orderId, 0.2)]
    serialisable()
    await Promise.all([inspect(one, 0.1), inspect(two, 0.2)])
    expect(held()).toBe(0.3)
    balanced()
  })
  it('inspected and cancelled at once do only one', async () => {
    const id = await receive((await ordered()).orderId, 5)
    serialisable()
    expect(states(await Promise.allSettled([inspect(id, 5), cancelGrn(id)]))).toEqual(['fulfilled', 'rejected'])
    expect(held() ?? 0).toBe(doc(`grns/${id}`).status === 'inspected' ? 5 : 0)
  })
  it('cannot be cancelled once some of the stock was issued, until it is back', async () => {
    const { id } = await inStock(10)
    const { moveIds } = await issue(0.001)
    await expect(cancelGrn(id)).rejects.toMatchObject(REFUSED)
    expect([held(), doc(`grns/${id}`).status]).toEqual([9.999, 'inspected'])
    await reverse(moveIds[0])
    await cancelGrn(id)
    expect(held()).toBe(0)
    await expect(cancelGrn(id)).rejects.toMatchObject(REFUSED)
    balanced()
  })
  it('cancel all lines or none when one is short', async () => {
    const { orderId } = await ordered([line(10), line(4, 'wire')])
    const id = await receive(orderId, 0, { lines: [{ itemId: 'cement', qty: 10 }, { itemId: 'wire', qty: 4 }] })
    await inspect(id, 0, { lines: [{ itemId: 'cement', acceptedQty: 10 }, { itemId: 'wire', acceptedQty: 4 }] })
    await issue(1, { lines: [{ itemId: 'wire', qty: 1 }] })
    await expect(cancelGrn(id)).rejects.toMatchObject(REFUSED)
    expect([held(), held('wire')]).toEqual([10, 3])
  })
})

describe('an order with goods received', () => {
  it('cannot be cancelled, change vendor or drop below what came', async () => {
    const { requisitionId, orderId } = await ordered()
    const id = await receive(orderId, 6)
    const amend = (extra: object) => saveOrder(requisitionId, { id: orderId, version: versionOf(`purchase_orders/${orderId}`), ...extra })
    const cancel = () => call(orders.procOrderCancel, buyer, { id: orderId, version: versionOf(`purchase_orders/${orderId}`), reason: 'r' })
    for (const step of [() => undefined, () => inspect(id, 6)]) {
      await step()
      await expect(cancel()).rejects.toMatchObject(REFUSED)
      await expect(amend({ vendorId: 'v2' })).rejects.toMatchObject(REFUSED)
      await expect(amend({ lines: [line(5.999)] })).rejects.toMatchObject(REFUSED)
    }
    await expect(amend({ lines: [line(6)] })).resolves.toMatchObject({ status: 'draft' })
    await cancelGrn(id)
    await expect(cancel()).resolves.toBeTruthy()
  })
  it('cannot be cancelled or cut while a receipt is entered', async () => {
    const { requisitionId, orderId } = await ordered()
    serialisable()
    expect(states(await Promise.allSettled([receive(orderId, 6), saveOrder(requisitionId, { id: orderId, version: 3, lines: [line(5)] })]))).toEqual(['fulfilled', 'rejected'])
  })
  describe('whose amendment was rejected', () => {
    const rejected = async () => {
      const made = await ordered()
      await inspect(await receive(made.orderId, 10), 10)
      await saveOrder(made.requisitionId, { id: made.orderId, version: 3, lines: [line(10, 'cement')].map(row => ({ ...row, ratePaise: 900 })) })
      await decide(await submitOrder(made.orderId), 'reject')
      expect(doc(`purchase_orders/${made.orderId}`).status).toBe('rejected')
      return made
    }
    it('still uses up the requisition', async () => expect(saveOrder((await rejected()).requisitionId)).rejects.toMatchObject(REFUSED))
    it('still keeps the requisition from being cancelled', async () => {
      const { requisitionId } = await rejected()
      await expect(call(reqs.procRequisitionCancel, buyer, { id: requisitionId, version: versionOf(`requisitions/${requisitionId}`), reason: 'r' })).rejects.toMatchObject(REFUSED)
    })
  })
})

describe('stores', () => {
  it('issue down to zero and never below', async () => {
    await inStock(1)
    for (const qty of [0.1, 0.2, 0.7]) await issue(qty)
    expect(held()).toBe(0)
    await expect(issue(0.001)).rejects.toMatchObject(REFUSED)
    balanced()
  })
  it('never go below zero when issued in parallel', async () => {
    await inStock(10)
    const retries = serialisable()
    expect(states(await Promise.allSettled([issue(6), issue(6)]))).toEqual(['fulfilled', 'rejected'])
    expect(held()).toBe(4)
    expect(retries()).toBeGreaterThan(0)
    balanced()
  })
  it.each([0, -5, NaN, 0.0001, '1', null])('refuse an issue of %s', async qty => {
    await inStock(10)
    await expect(issue(qty)).rejects.toMatchObject(BAD)
    expect(held()).toBe(10)
  })
  it('refuse an incomplete issue and one of an item not held', async () => {
    await inStock(10)
    for (const extra of [{ storeId: 'nowhere' }, { issuedTo: ' ' }, { projectId: 'nowhere' }, { date: '2099-01-01' }, { date: '2026-02-29' }, { lines: [] }, { lines: [{ itemId: 'cement', qty: 6 }, { itemId: ' cement', qty: 6 }] }]) await expect(issue(1, extra)).rejects.toMatchObject(BAD)
    await expect(issue(1, { lines: [{ itemId: 'cement', qty: 1 }, { itemId: 'wire', qty: 1 }] })).rejects.toMatchObject(REFUSED)
    expect(held()).toBe(10)
  })
  it('take an issue back once only, also in parallel', async () => {
    await inStock(10)
    const first = (await issue(2.5)).moveIds[0]
    await reverse(first)
    await expect(reverse(first)).rejects.toMatchObject(REFUSED)
    const second = (await issue(3)).moveIds[0]
    serialisable()
    expect(states(await Promise.allSettled([reverse(second), reverse(second)]))).toEqual(['fulfilled', 'rejected'])
    expect(held()).toBe(10)
    expect(moves().map(move => move.kind).sort()).toEqual(['issue', 'issue', 'receipt', 'reversal', 'reversal'])
    balanced()
  })
  it('reverse issues only', async () => {
    const { id } = await inStock(10)
    const { moveIds } = await issue(1)
    await reverse(moveIds[0])
    for (const moveId of [`grn-${id}-cement`, `rev-${moveIds[0]}`]) await expect(reverse(moveId)).rejects.toMatchObject(REFUSED)
    await expect(reverse('none')).rejects.toMatchObject(code('not-found'))
  })
})

describe('the low-stock notice', () => {
  it('is sent when the level reaches the reorder quantity, once per crossing', async () => {
    await inStock(10)
    await reorder(5)
    await issue(4.999)
    expect(notices()).toHaveLength(0)
    const { moveIds } = await issue(0.001)
    expect(notices(keeper)).toHaveLength(1)
    await issue(1)
    expect(notices(keeper)).toHaveLength(1)
    await reverse(moveIds[0])
    await issue(0.5)
    expect(notices(keeper)).toHaveLength(1)
  })
  it('is sent again after the level recovers and falls again', async () => {
    await inStock(10)
    await reorder(5)
    const { moveIds } = await issue(6)
    await reverse(moveIds[0])
    await issue(6)
    expect(notices(keeper)).toHaveLength(2)
  })
  it('is sent once when two issues cross together', async () => {
    await inStock(10)
    await reorder(5)
    serialisable()
    await Promise.all([issue(5), issue(1)])
    expect(notices(keeper)).toHaveLength(1)
  })
  it('is off at zero, and a stale or bad level is refused', async () => {
    await inStock(10)
    await reorder(0)
    await expect(reorder(5)).rejects.toMatchObject(code('aborted'))
    for (const qty of [-1, NaN, 1.0001, '5', null, undefined]) await expect(reorder(qty, 1)).rejects.toMatchObject(BAD)
    await issue(10)
    expect(notices()).toHaveLength(0)
  })
  it('does not go to people HR records as exited', async () => {
    await inStock(10)
    await reorder(5)
    put('hr_employees/e', { email: 'sto2@x.com', status: 'exited' })
    await issue(6)
    expect(notices(keeper)).toHaveLength(1)
    expect(notices('sto2@x.com')).toHaveLength(0)
  })
})

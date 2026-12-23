import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authed, createFake } from '../phase4/testKit'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('../phase4/testKit').createFake> }))
vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async original => ({ ...(await original<object>()), getFirestore: () => fake.current!.db }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (first: unknown, second?: unknown) => second ?? first }
})

const stock = await import('./stock')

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
const keeper = 'sto@x.com'

beforeEach(() => {
  fake.current = createFake()
  const users = [['adm', 'admin'], ['sto', 'store'], ['sto2', 'store'], ['look', 'viewer']]
  for (const [name, role] of users) put(`allowlist/${name}@x.com`, { role })
  put('shared_documents/access', { doc: { users: users.map(([name, roleId]) => ({ email: `${name}@x.com`, name, roleId, status: 'Active' })) } })
  put('procurement_settings/main', { storeRoles: ['store'], viewRoles: ['viewer'], stores: [{ id: 'main', label: 'Main' }, { id: 'site', label: 'Site' }, { id: 'old', label: 'Old', active: false }], version: 1 })
  for (const id of ['cement', 'wire']) put(`proc_items/${id}`, { name: id, categoryId: 'civil', unitId: 'nos', active: true, version: 1 })
})
// Firestore refuses undefined values; the in-memory one does not.
const holes = () => [...fake.current!.docs].flatMap(([path, data]) => {
  const look = (value: any, at: string): string[] => value === undefined ? [at] : value && typeof value === 'object' ? Object.entries(value).flatMap(([key, row]) => look(row, `${at}.${key}`)) : []
  return look(data, path)
})
afterEach(() => expect(holes()).toEqual([]))

let key = 0
const adjust = (countedQty: unknown, expectedQty: unknown, extra: object = {}, by = keeper) => call(stock.procStockAdjust, by, { retryKey: `k${++key}`, storeId: 'main', itemId: 'cement', countedQty, expectedQty, reason: 'count', ...extra })
const transfer = (qty: unknown, extra: object = {}) => call(stock.procStockTransfer, keeper, { retryKey: `k${++key}`, fromStoreId: 'main', toStoreId: 'site', date: '2026-01-06', lines: [{ itemId: 'cement', qty }], ...extra })
const issue = (qty: unknown, extra: object = {}) => call(stock.procStockIssue, keeper, { storeId: 'main', projectId: 'Sterlitee Heights', issuedTo: 'Site team', date: '2026-01-06', lines: [{ itemId: 'cement', qty }], ...extra })
const held = (store = 'main', itemId = 'cement') => doc(`stock_levels/${store}_${itemId}`)?.qty
const moves = () => [...fake.current!.docs].filter(([path]) => path.startsWith('stock_moves/')).map(([, data]) => data as any)
const balanced = () => {
  for (const store of ['main', 'site']) expect(moves().filter(move => move.storeId === store && move.itemId === 'cement').reduce((sum, move) => sum + Math.round(move.qty * 1000), 0)).toBe(Math.round((held(store) ?? 0) * 1000))
}
const notices = () => [...fake.current!.docs.keys()].filter(path => path.startsWith('notifications/stock-low') && path.endsWith(keeper))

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

describe('who may adjust and transfer', () => {
  it('is storekeepers and admins only', async () => {
    for (const fn of [stock.procStockAdjust, stock.procStockTransfer]) {
      await expect(raw(fn, { data: {} })).rejects.toMatchObject(code('unauthenticated'))
      await expect(raw(fn, { auth: authed(keeper, { portalCustomerId: 'c' }), data: {} })).rejects.toMatchObject(DENIED)
      await expect(call(fn, 'look@x.com')).rejects.toMatchObject(DENIED)
    }
    put('hr_employees/e', { email: keeper, status: 'exited' })
    for (const fn of [stock.procStockAdjust, stock.procStockTransfer]) await expect(call(fn, keeper)).rejects.toMatchObject(DENIED)
  })
})

describe('adjustments', () => {
  it('enter an opening balance, then move stock by the difference', async () => {
    await adjust(10.5, 0)
    await adjust(0.1, 10.5)
    await adjust(0.3, 0.1)
    expect(moves().map(move => [move.kind, move.qty, move.note])).toEqual([['adjustment', 10.5, 'count'], ['adjustment', -10.4, 'count'], ['adjustment', 0.2, 'count']])
    await adjust(0, 0.3)
    expect(held()).toBe(0)
    balanced()
  })
  it('refuse a count made on old figures', async () => {
    await adjust(10, 0)
    await issue(1)
    for (const expected of [10, 0, undefined, null, '9', NaN]) await expect(adjust(12, expected)).rejects.toMatchObject(code('aborted'))
    expect(held()).toBe(9)
  })
  it.each([-1, NaN, 1.0001, '5', null, undefined, Infinity])('refuse a count of %s', async counted => expect(adjust(counted, 0)).rejects.toMatchObject(BAD))
  it('need a reason, a key, a known store and item, and a real change', async () => {
    for (const extra of [{ reason: '  ' }, { retryKey: undefined }, { retryKey: '' }, { retryKey: 'a/b' }, { retryKey: 7 }, { storeId: 'nowhere' }]) await expect(adjust(1, 0, extra)).rejects.toMatchObject(BAD)
    await expect(adjust(1, 0, { itemId: 'none' })).rejects.toMatchObject(code('not-found'))
    await expect(adjust(0, 0)).rejects.toMatchObject(REFUSED)
    expect(moves()).toEqual([])
  })
  it('keep the reorder level and warn when a count crosses it', async () => {
    await adjust(10, 0)
    await call(stock.procReorderSet, keeper, { storeId: 'main', itemId: 'cement', reorderQty: 5 })
    await adjust(5, 10)
    expect(doc('stock_levels/main_cement')).toMatchObject({ qty: 5, reorderQty: 5, low: true })
    expect(notices()).toHaveLength(1)
  })
  it('made together from the same figures keep only one', async () => {
    await adjust(10, 0)
    serialisable()
    expect(states(await Promise.allSettled([adjust(8, 10), adjust(7, 10)]))).toEqual(['fulfilled', 'rejected'])
    balanced()
  })
  it('and an issue together never lose the issue', async () => {
    await adjust(10, 0)
    serialisable()
    const [counted, issued] = await Promise.allSettled([adjust(9, 10), issue(4)])
    expect(issued.status).toBe('fulfilled')
    expect(held()).toBe(counted.status === 'fulfilled' ? 5 : 6)
    balanced()
  })
  it('are not reversed as issues', async () => {
    const { id } = await adjust(10, 0)
    await expect(call(stock.procStockReverse, keeper, { moveId: id, reason: 'r' })).rejects.toMatchObject(REFUSED)
  })
})

describe('transfers', () => {
  beforeEach(async () => { await adjust(10, 0) })
  it('move both sides with one reference', async () => {
    const { id, moveIds } = await transfer(2.5)
    expect([held('main'), held('site')]).toEqual([7.5, 2.5])
    expect(moveIds.map((move: string) => doc(`stock_moves/${move}`))).toEqual([expect.objectContaining({ storeId: 'main', qty: -2.5, ref: id, kind: 'transfer' }), expect.objectContaining({ storeId: 'site', qty: 2.5, ref: id, kind: 'transfer' })])
    balanced()
  })
  it('change neither side when one line cannot go', async () => {
    await adjust(1, 0, { itemId: 'wire' })
    const lines = [{ itemId: 'cement', qty: 5 }, { itemId: 'wire', qty: 1.001 }]
    await expect(transfer(0, { lines })).rejects.toMatchObject(REFUSED)
    put('stock_levels/site_cement', { storeId: 'site', itemId: 'cement', name: 'cement', unitId: 'bag', qty: 0, reorderQty: 0, reorderVersion: 0, low: false })
    await expect(transfer(5)).rejects.toMatchObject(REFUSED)
    expect([held('main'), held('site'), held('site', 'wire')]).toEqual([10, 0, undefined])
    expect(moves()).toHaveLength(2)
  })
  it('refuse the same, an unknown or a closed store, but empty a closed one', async () => {
    for (const extra of [{ toStoreId: 'main' }, { toStoreId: 'nowhere' }, { fromStoreId: 'nowhere' }, { toStoreId: 'old' }, { date: '2099-01-01' }, { retryKey: undefined }, { lines: [{ itemId: 'cement', qty: 1 }, { itemId: 'cement', qty: 1 }] }]) await expect(transfer(1, extra)).rejects.toMatchObject(BAD)
    await adjust(3, 0, { storeId: 'old' })
    await transfer(3, { fromStoreId: 'old' })
    expect([held('old'), held('site')]).toEqual([0, 3])
  })
  it.each([0, -1, NaN, 1.0001, '1'])('refuse %s', async qty => expect(transfer(qty)).rejects.toMatchObject(BAD))
  it('together never take a store below zero', async () => {
    serialisable()
    expect(states(await Promise.allSettled([transfer(6), transfer(6), issue(6)]))).toEqual(['fulfilled', 'rejected', 'rejected'])
    expect(held('main')).toBe(4)
    balanced()
  })
  it('in opposite directions together both hold', async () => {
    await adjust(10, 0, { storeId: 'site' })
    serialisable()
    await Promise.all([transfer(3), transfer(5, { fromStoreId: 'site', toStoreId: 'main' })])
    expect([held('main'), held('site')]).toEqual([12, 8])
  })
  it('warn once for the store that runs low, and not for the one receiving', async () => {
    for (const storeId of ['main', 'site']) await call(stock.procReorderSet, keeper, { storeId, itemId: 'cement', reorderQty: 5 })
    await transfer(6)
    expect(notices()).toHaveLength(1)
  })
})

describe('retry keys', () => {
  beforeEach(async () => { await adjust(10, 0) })
  const cases = [
    ['adjust', () => adjust(4, 10, { retryKey: 'same' }), 4], ['transfer', () => transfer(6, { retryKey: 'same' }), 4], ['issue', () => issue(6, { retryKey: 'same' }), 4],
  ] as const
  it.each(cases)('give a repeated %s the first answer', async (_name, run, left) => {
    const first = await run()
    expect(await run()).toEqual(first)
    expect(held()).toBe(left)
    balanced()
  })
  it.each(cases)('count a %s sent twice at once only once', async (_name, run, left) => {
    serialisable()
    const [one, two] = await Promise.all([run(), run()])
    expect(one).toEqual(two)
    expect(held()).toBe(left)
    balanced()
  })
  it('refuse another change of any kind under a used key', async () => {
    await issue(1, { retryKey: 'same' })
    for (const run of [() => issue(2, { retryKey: 'same' }), () => issue(1, { retryKey: 'same', issuedTo: 'Other' }), () => adjust(5, 9, { retryKey: 'same' }), () => transfer(1, { retryKey: 'same' })]) await expect(run()).rejects.toMatchObject(code('already-exists'))
    expect(held()).toBe(9)
  })
  it('are free again when the first try failed', async () => {
    await expect(transfer(11, { retryKey: 'same' })).rejects.toMatchObject(REFUSED)
    await adjust(20, 10)
    await expect(transfer(11, { retryKey: 'same' })).resolves.toBeTruthy()
  })
  it('belong to one person', async () => {
    await adjust(9, 10, { retryKey: 'same' })
    await adjust(8, 9, { retryKey: 'same' }, 'sto2@x.com')
    expect(held()).toBe(8)
  })
  it('are optional for issues, which then each count', async () => {
    await issue(1)
    await issue(1)
    expect(held()).toBe(8)
  })
  it('answer after the stock has moved on, without a second change', async () => {
    const first = await adjust(9, 10, { retryKey: 'same' })
    await issue(2)
    expect(await adjust(9, 10, { retryKey: 'same' })).toEqual(first)
    expect(held()).toBe(7)
  })
})

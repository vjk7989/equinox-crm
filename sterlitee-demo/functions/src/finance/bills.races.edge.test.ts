// R9 changed live billing: random cancels, payments, approvals, reversals and receipts at the same moment must leave money, bill
// numbers and goods receipts agreeing with each other.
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
const { crmApprovalDecide } = await import('../crmApprovals')

// A case takes 3 to 5 s here and longer in CI.
vi.setConfig({ testTimeout: 60_000 })

const call = (fn: unknown, email: string, data: unknown = {}) => (fn as (request: unknown) => Promise<any>)({ auth: authed(email), data })
const put = (path: string, data: object) => void fake.current!.docs.set(path, data as never)
const under = (name: string) => [...fake.current!.docs].filter(([path]) => path.startsWith(`${name}/`)).map(([path, row]) => ({ id: path.split('/')[1], ...row as any }))
const ENTITY = 'sterlitee-developers-llp'
const PROJECT = 'Sterlitee Heights'
const LINE = { itemId: 'cement', name: 'cement', unitId: 'nos', categoryId: 'civil' }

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

// Reads and writes outside a transaction take time too, so work left outside one can be overtaken.
const slow = () => {
  const { db } = fake.current! as any
  const wait = () => new Promise(done => setTimeout(done, Math.floor(rnd() * 4)))
  const doc = db.doc
  const collection = db.collection
  const query = (found: any): any => ({ ...found, where: (...args: unknown[]) => query(found.where(...args)), get: async () => { await wait(); return found.get() } })
  const reference = (found: any) => ({ ...found, ...Object.fromEntries(['get', 'set', 'update', 'create'].map(key => [key, async (...args: unknown[]) => { await wait(); return found[key](...args) }])) })
  db.doc = (path: string) => reference(doc(path))
  db.collection = (name: string) => { const found = collection(name); return { ...query(found), doc: (id?: string) => reference(found.doc(id)) } }
}

// The same numbers every run.
let seed = 1
const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647
const pick = <T,>(list: T[]): T => list[Math.floor(rnd() * list.length)]
const live = (bill: any) => bill.status !== 'cancelled' && bill.status !== 'rejected'
const allocated = (states: string[], billId: string) => under('crm_vendor_payments').filter(row => states.includes(row.status) && !row.reversalOf)
  .flatMap(row => row.allocations).filter(line => line.billId === billId).reduce((sum, line) => sum + line.amountPaise, 0)

function check(where: string) {
  const bills = under('crm_bills')
  for (const bill of bills) {
    const [held, paid] = [allocated(['requested', 'approved'], bill.id), allocated(['paid'], bill.id)]
    expect([bill.id, bill.paidPaise], where).toEqual([bill.id, paid])
    if (!live(bill)) expect(held + paid, `${where}: money on a cancelled bill`).toBe(0)
    expect(held + paid, `${where}: more than the bill`).toBeLessThanOrEqual(bill.netPayablePaise)
  }
  for (const number of ['a', 'b']) {
    const same = bills.filter(bill => live(bill) && bill.vendorBillNo.toLowerCase() === number)
    expect(same.length, `${where}: one live bill per number`).toBeLessThanOrEqual(1)
    const key = fake.current!.docs.get(`crm_bill_keys/v1_${number}`) as any
    if (key) expect([key.active, ...(same.length ? [key.billId] : [])], `${where}: number held`).toEqual([same.length === 1, ...same.map(bill => bill.id)])
  }
  for (const receipt of under('grns')) {
    const naming = bills.filter(bill => live(bill) && bill.grnIds?.includes(receipt.id)).map(bill => bill.id)
    if (naming.length) expect(naming, `${where}: receipt`).toContain(receipt.billId)
    else expect(receipt.billId ?? '', `${where}: receipt`).toBe('')
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T06:00:00Z') })
})
afterEach(() => { vi.useRealTimers() })

describe('done at the same moment', () => {
  it.each(Array.from({ length: 12 }, (_, index) => index + 1))('random work on the same bills adds up, set %i', async set => {
    seed = set * 7919
    for (let round = 0; round < 4; round += 1) {
      fake.current = createFake()
      for (const [name, role] of [['adm', 'admin'], ['adm2', 'admin'], ['acc', 'accounts']]) put(`allowlist/${name}@x.com`, { role })
      put('crm_vendors/v1', { name: 'v1', state: '', termsDays: 30, payeeKind: 'company', archived: false })
      put('shared_documents/crm_settings', { doc: { finance: {}, approvals: {} } })
      put('purchase_orders/po1', { number: 'PO-1', requisitionId: 'r1', vendorId: 'v1', vendorName: 'v1', entityId: ENTITY, projectId: PROJECT, lines: [{ ...LINE, qty: 10, ratePaise: 1000, gstRateBp: 1800, amountPaise: 10_000 }], totalPaise: 11_800, status: 'approved', version: 3 })
      put('grns/g1', { number: 'g1', orderId: 'po1', vendorId: 'v1', entityId: ENTITY, projectId: PROJECT, storeId: 'main', receivedOn: '2026-01-05', lines: [{ ...LINE, receivedQty: 10, acceptedQty: 10, reason: '' }], status: 'inspected', version: 2, history: [] })
      serialisable()
      slow()
      const make = () => {
        const ordered = rnd() < 0.4
        return call(billCreate, 'acc@x.com', { projectId: PROJECT, vendorId: 'v1', vendorBillNo: pick(['A', 'a', 'B']), billDate: '2026-12-01', departmentId: 'Construction', headId: 'Materials', taxable: '100.00', gstRateBp: 1800, ...(ordered ? { poId: 'po1', grnIds: ['g1'] } : {}) })
      }
      const one = () => {
        const bill = () => pick(under('crm_bills').filter(live).map(row => row.id).concat('nope'))
        const payment = (state: string) => pick([...under('crm_vendor_payments').filter(row => row.status === state).map(row => row.id), 'nope'])
        const waiting = pick([...under('approvals').filter(row => row.status === 'pending').map(row => row.id), 'nope'])
        return pick<() => Promise<any>>([
          make,
          () => call(billCancel, 'acc@x.com', { id: bill(), reason: 'wrong' }),
          () => call(vendorPaymentRequest, 'acc@x.com', { vendorId: 'v1', allocations: [{ billId: bill(), amount: pick(['118.00', '60.00', '59.00']) }] }),
          () => call(crmApprovalDecide, pick(['adm@x.com', 'adm2@x.com']), { id: waiting, decision: pick(['approve', 'approve', 'reject']), note: 'ok' }),
          () => call(vendorPaymentRecord, 'acc@x.com', { id: payment('approved'), mode: 'Cash', paidOn: '2026-12-02' }),
          () => call(vendorPaymentReverse, 'acc@x.com', { id: payment('paid'), reason: 'bounced' }),
        ])()
      }
      await make()
      for (let step = 0; step < 6; step += 1) {
        const results = await Promise.allSettled(Array.from({ length: 4 }, one))
        for (const row of results) if (row.status === 'rejected') expect(row.reason.code, String(row.reason)).toMatch(/^[a-z-]+$/)
        check(`set ${set}, round ${round}, step ${step}`)
      }
    }
  }, 60_000)
})

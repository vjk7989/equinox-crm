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
const rfqs = await import('./rfq')
const orders = await import('./orders')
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
const buyer = 'buy@x.com'

beforeEach(() => {
  fake.current = createFake()
  const users = [['adm', 'admin'], ['buy', 'purchase'], ['site', 'engineer'], ['site2', 'engineer'], ['exe', 'executive'], ['look', 'viewer']]
  for (const [name, role] of users) put(`allowlist/${name}@x.com`, { role })
  put('shared_documents/access', { doc: { users: users.map(([name, roleId]) => ({ email: `${name}@x.com`, name, roleId, status: 'Active' })) } })
  put('procurement_settings/main', { buyRoles: ['purchase'], requestRoles: ['engineer'], viewRoles: ['viewer'], version: 1 })
  for (const vendor of ['v1', 'v2', 'v3']) put(`crm_vendors/${vendor}`, { name: vendor, state: 'Telangana' })
  for (const [id, categoryId] of [['cement', 'civil'], ['wire', 'electrical'], ['tile', 'finishing']]) put(`proc_items/${id}`, { name: id, categoryId, unitId: 'nos', gstRateBp: 1800, hsn: '2523', active: true, version: 1, createdBy: buyer })
})
afterEach(() => void vi.useRealTimers())

type Given = { itemId: string; qty: number; estRatePaise: number }
const CEMENT: Given = { itemId: 'cement', qty: 10, estRatePaise: 1000 }
const saveReq = (lines: unknown = [CEMENT], extra: object = {}, by = 'site@x.com') => call(reqs.procRequisitionSave, by, { projectId: 'Sterlitee Heights', neededBy: '2027-01-15', lines, ...extra })
const decide = (id: string, decision = 'approve', by = 'adm@x.com') => call(crmApprovalDecide, by, { id, decision, note: 'ok' })
const approved = async (lines: Given[] = [CEMENT]): Promise<string> => {
  const { id } = await saveReq(lines)
  await decide((await call(reqs.procRequisitionSubmit, 'site@x.com', { id, version: 1 })).approvalId)
  return id
}
const L = (qty: unknown = 10, ratePaise: unknown = 1000, itemId: unknown = 'cement') => ({ itemId, qty, ratePaise, gstRateBp: 1800 })
const saveOrder = (requisitionId: string, extra: object = {}) => call(orders.procOrderSave, buyer, { requisitionId, vendorId: 'v1', deliveryDate: '2027-02-01', lines: [L()], ...extra })
const submit = (id: string) => call(orders.procOrderSubmit, buyer, { id, version: doc(`purchase_orders/${id}`).version })
const versions = async (id: string) => (await call(orders.procOrderVersions, 'look@x.com', { id })).rows
const cancelOrder = (id: string) => call(orders.procOrderCancel, buyer, { id, version: doc(`purchase_orders/${id}`).version, reason: 'r' })
const approvedOrder = async (requisitionId: string) => {
  const { id } = await saveOrder(requisitionId)
  await decide((await submit(id)).approvalId)
  return id as string
}
const ask = async (requisitionId: string, extra: object = {}) => (await call(rfqs.procRfqSave, buyer, { requisitionId, vendorIds: ['v1', 'v2'], dueDate: '2099-01-01', ...extra })).id as string
const quote = (rfqId: string, vendorId: string, ratePaise: unknown, extra: object = {}) =>
  call(rfqs.procQuoteSave, buyer, { rfqId, vendorId, version: doc(`quotes/${rfqId}_${vendorId}`)?.version, lines: [{ itemId: 'cement', ratePaise, gstRateBp: 1800 }], ...extra })
const select = (id: string, vendorId: string, reason?: string) => call(rfqs.procRfqSelect, buyer, { id, version: doc(`rfqs/${id}`).version, quoteId: `${id}_${vendorId}`, reason })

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

describe('who may call', () => {
  const all = [reqs.procSettingsSave, reqs.procItemSave, reqs.procRequisitionSave, reqs.procRequisitionSubmit, reqs.procRequisitionCancel, reqs.procList, rfqs.procRfqSave, rfqs.procQuoteSave, rfqs.procRfqGet, rfqs.procRfqSelect, orders.procOrderSave, orders.procOrderSubmit, orders.procOrderCancel]
  it('refuses signed-out, unverified, portal and uninvited callers everywhere', async () => {
    for (const fn of all) {
      await expect(raw(fn, { data: {} })).rejects.toMatchObject(code('unauthenticated'))
      await expect(raw(fn, { auth: authed('adm@x.com', { email_verified: false }), data: {} })).rejects.toMatchObject(code('unauthenticated'))
      await expect(raw(fn, { auth: authed('adm@x.com', { portalCustomerId: 'c' }), data: {} })).rejects.toMatchObject(DENIED)
      await expect(raw(fn, { auth: authed('adm@x.com', { portalPartnerId: 'c' }), data: {} })).rejects.toMatchObject(DENIED)
      await expect(call(fn, 'who@x.com')).rejects.toMatchObject(DENIED)
    }
  })
  it('refuses exited and deactivated staff, admins included', async () => {
    put('hr_employees/e1', { email: 'Adm@x.com', status: 'exited' })
    const access = doc('shared_documents/access')
    access.doc.users[1].status = 'Inactive'
    for (const fn of all) for (const who of ['adm@x.com', buyer]) await expect(call(fn, who)).rejects.toMatchObject(DENIED)
  })
  it('is admin only until roles are set', async () => {
    fake.current!.docs.delete('procurement_settings/main')
    for (const who of [buyer, 'site@x.com', 'look@x.com']) for (const fn of all) await expect(call(fn, who)).rejects.toMatchObject(DENIED)
    await expect(call(reqs.procList, 'adm@x.com', { kind: 'order' })).resolves.toMatchObject({ rows: [] })
  })
  it('lets a viewer read and nothing else, and a requester not buy', async () => {
    await expect(call(reqs.procList, 'look@x.com', { kind: 'order' })).resolves.toMatchObject({ can: { request: false, buy: false } })
    for (const fn of all.filter(row => row !== reqs.procList && row !== rfqs.procRfqGet)) await expect(call(fn, 'look@x.com')).rejects.toMatchObject(DENIED)
    for (const fn of all.slice(6).filter(row => row !== rfqs.procRfqGet)) await expect(call(fn, 'site@x.com')).rejects.toMatchObject(DENIED)
    await expect(call(reqs.procSettingsSave, buyer, { version: 1 })).rejects.toMatchObject(DENIED)
  })
  it('keeps one requester out of another one\'s requisition without naming its content', async () => {
    const { id, number } = await saveReq()
    for (const [fn, data] of [[reqs.procRequisitionSubmit, {}], [reqs.procRequisitionCancel, { reason: 'r' }]] as const) {
      const error = await call(fn, 'site2@x.com', { id, version: 1, ...data }).catch(caught => caught)
      expect(error).toMatchObject(DENIED)
      expect(error.message).not.toMatch(new RegExp(`${number}|site@|cement`))
    }
    await expect(saveReq([CEMENT], { id, version: 1 }, 'site2@x.com')).rejects.toMatchObject(DENIED)
  })
  it('does not let a browser raise a procurement approval', async () => {
    const { id } = await saveReq()
    for (const type of ['requisition', 'purchase-order']) await expect(call(crmApprovalSubmit, 'adm@x.com', { type, subjectId: id, amount: 1 })).rejects.toMatchObject(DENIED)
  })
  it('refuses an unknown list kind', async () => {
    for (const kind of [undefined, 'toString', '__proto__', 'crm_leads']) await expect(call(reqs.procList, 'adm@x.com', { kind })).rejects.toMatchObject(BAD)
  })
})

describe('settings and items', () => {
  it('keep what a partial settings save leaves out', async () => {
    await call(reqs.procSettingsSave, 'adm@x.com', { version: 1, qtyTolerancePct: 5 })
    expect(doc('procurement_settings/main')).toMatchObject({ version: 2, qtyTolerancePct: 5, buyRoles: ['purchase'], requestRoles: ['engineer'] })
    await expect(call(reqs.procSettingsSave, 'adm@x.com', { version: 1 })).rejects.toMatchObject(code('aborted'))
  })
  it.each([-1, -0.001, 100.001, 101, '5', null, NaN, Infinity])('refuse a tolerance of %s and store nothing', async value => {
    for (const key of ['qtyTolerancePct', 'amountTolerancePct']) await expect(call(reqs.procSettingsSave, 'adm@x.com', { version: 1, [key]: value })).rejects.toMatchObject(BAD)
    expect(doc('procurement_settings/main').version).toBe(1)
  })
  it.each([0, 12.5, 100])('accept a tolerance of %s', async value => {
    await call(reqs.procSettingsSave, 'adm@x.com', { version: 1, qtyTolerancePct: value, amountTolerancePct: value })
    expect(doc('procurement_settings/main')).toMatchObject({ qtyTolerancePct: value, amountTolerancePct: value })
  })
  it('do not switch an inactive item on, or clear its GST and HSN, when a save omits them', async () => {
    patch('proc_items/cement', { active: false })
    await call(reqs.procItemSave, buyer, { id: 'cement', version: 1, name: 'Cement 53', categoryId: 'civil', unitId: 'nos' })
    expect(doc('proc_items/cement')).toMatchObject({ name: 'Cement 53', active: false, gstRateBp: 1800, hsn: '2523' })
  })
  it('refuse a stale item, a missing item and a bad GST rate', async () => {
    const save = (extra: object) => call(reqs.procItemSave, buyer, { id: 'cement', version: 1, name: 'n', categoryId: 'civil', unitId: 'nos', ...extra })
    await expect(save({ version: 0 })).rejects.toMatchObject(code('aborted'))
    await expect(save({ id: 'none' })).rejects.toMatchObject(code('not-found'))
    for (const gstRateBp of [-1, 1.5, 10_001, NaN, '18']) await expect(save({ gstRateBp })).rejects.toMatchObject(BAD)
    await expect(save({ categoryId: 'nope' })).rejects.toMatchObject(BAD)
  })
})

describe('requisitions', () => {
  it.each([[[]], [null], [[CEMENT, CEMENT]], [[CEMENT, { ...CEMENT, itemId: ' cement ' }]], [[null]], [[{ ...CEMENT, itemId: 'a/b' }]], [[{ ...CEMENT, itemId: 'none' }]], [Array.from({ length: 101 }, () => CEMENT)],
    [[{ ...CEMENT, qty: 0 }]], [[{ ...CEMENT, qty: -1 }]], [[{ ...CEMENT, qty: NaN }]], [[{ ...CEMENT, qty: 1.0001 }]], [[{ ...CEMENT, estRatePaise: 0 }]], [[{ ...CEMENT, estRatePaise: 1.5 }]], [[{ ...CEMENT, qty: 1e9, estRatePaise: 1e11 }]],
  ])('refuse bad lines %#', async lines => expect(saveReq(lines)).rejects.toMatchObject(BAD))
  it('refuse an impossible date or unknown project', async () => {
    for (const neededBy of ['2027-02-29', '2027-02-30', '2027-13-01', '2027-04-31', '', null, '15-01-2027']) await expect(saveReq([CEMENT], { neededBy })).rejects.toMatchObject(BAD)
    await expect(saveReq([CEMENT], { neededBy: '2028-02-29' })).resolves.toBeTruthy()
    await expect(saveReq([CEMENT], { projectId: 'nowhere' })).rejects.toMatchObject(BAD)
  })
  it('keep the note when a change omits it', async () => {
    const { id } = await saveReq([CEMENT], { note: 'use grade 53' })
    await saveReq([{ ...CEMENT, qty: 11 }], { id, version: 1 })
    expect(doc(`requisitions/${id}`).note).toBe('use grade 53')
  })
  it('cannot be approved once cancelled, and the approver can still close the request', async () => {
    const { id } = await saveReq()
    const { approvalId, version } = await call(reqs.procRequisitionSubmit, 'site@x.com', { id, version: 1 })
    await call(reqs.procRequisitionCancel, 'site@x.com', { id, version, reason: 'r' })
    await expect(decide(approvalId)).rejects.toMatchObject(REFUSED)
    await decide(approvalId, 'reject')
    expect(doc(`requisitions/${id}`).status).toBe('cancelled')
    expect(doc(`approvals/${approvalId}`).status).toBe('rejected')
  })
  it('go back to draft on a change after rejection and need a fresh approval', async () => {
    const { id } = await saveReq()
    const { approvalId } = await call(reqs.procRequisitionSubmit, 'site@x.com', { id, version: 1 })
    await decide(approvalId, 'reject')
    await saveReq([CEMENT], { id, version: 3 })
    const second = await call(reqs.procRequisitionSubmit, 'site@x.com', { id, version: 4 })
    expect(second.approvalId).not.toBe(approvalId)
    expect(doc(`requisitions/${id}`).status).toBe('pending-approval')
  })
  it('obey selfApprove and adminOverride', async () => {
    const settle = async (approvals: object) => {
      put('shared_documents/crm_settings', { doc: { approvals } })
      const { id } = await saveReq([CEMENT], {}, 'adm@x.com')
      return decide((await call(reqs.procRequisitionSubmit, 'adm@x.com', { id, version: 1 })).approvalId)
    }
    await expect(settle({ selfApprove: false, adminOverride: false })).rejects.toMatchObject(REFUSED)
    await expect(settle({ selfApprove: true, adminOverride: false })).resolves.toMatchObject({ status: 'approved' })
    await expect(settle({ selfApprove: false, adminOverride: true })).resolves.toMatchObject({ status: 'approved' })
  })
  it('need the approvers of each category', async () => {
    const step = (role: string) => [{ kind: 'role', role }]
    put('shared_documents/crm_settings', { doc: { approvals: { adminOverride: false, chains: { requisition: [{ upTo: null, steps: step('admin') }, { upTo: null, steps: step('executive'), categoryId: 'electrical' }] } } } })
    const { id } = await saveReq([CEMENT, { ...CEMENT, itemId: 'wire' }])
    const { approvalId } = await call(reqs.procRequisitionSubmit, 'site@x.com', { id, version: 1 })
    await expect(decide(approvalId)).resolves.toMatchObject({ status: 'pending' })
    expect(doc(`requisitions/${id}`).status).toBe('pending-approval')
    await expect(decide(approvalId, 'approve', 'exe@x.com')).resolves.toMatchObject({ status: 'approved' })
    expect(doc(`requisitions/${id}`).status).toBe('approved')
  })
})

describe('quotes', () => {
  it('need an approved requisition and live vendors', async () => {
    const { id } = await saveReq()
    await expect(ask(id)).rejects.toMatchObject(REFUSED)
    const ready = await approved()
    put('crm_vendors/old', { name: 'old', archived: true })
    for (const vendor of ['old', 'missing']) await expect(ask(ready, { vendorIds: [vendor] })).rejects.toMatchObject(REFUSED)
    for (const vendorIds of [[], null, Array.from({ length: 21 }, (_, index) => `v${index}`)]) await expect(ask(ready, { vendorIds })).rejects.toMatchObject(BAD)
  })
  it.each([0, -1, 1.5, NaN, 1e12, '5', undefined])('refuse rate %s', async rate => {
    const rfqId = await ask(await approved())
    await expect(quote(rfqId, 'v1', rate)).rejects.toMatchObject(BAD)
  })
  it('must price every line', async () => {
    const rfqId = await ask(await approved([CEMENT, { ...CEMENT, itemId: 'wire' }]))
    await expect(quote(rfqId, 'v1', 5)).rejects.toThrow(/wire/)
  })
  it('refuse two prices for one item', async () => {
    const rfqId = await ask(await approved())
    await expect(quote(rfqId, 'v1', 1, { lines: [{ itemId: 'cement', ratePaise: 100 }, { itemId: 'cement', ratePaise: 900 }] })).rejects.toMatchObject(BAD)
  })
  it.each([['2026-12-31T18:29:59Z', false], ['2026-12-31T18:30:00Z', true]])('received %s against a 31 December due date is late: %s', async (now, late) => {
    const rfqId = await ask(await approved(), { dueDate: '2026-12-31' })
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) })
    await quote(rfqId, 'v1', 5)
    expect(doc(`quotes/${rfqId}_v1`).late).toBe(late)
  })
  it('count a late quote as the lowest', async () => {
    const rfqId = await ask(await approved())
    await quote(rfqId, 'v2', 100)
    patch(`rfqs/${rfqId}`, { dueDate: '2020-01-01' })
    await quote(rfqId, 'v1', 50)
    const { quotes } = await call(rfqs.procRfqGet, buyer, { id: rfqId })
    expect(quotes.map((row: any) => [row.vendorId, row.late, row.lowest])).toEqual([['v1', true, true], ['v2', false, false]])
    await expect(select(rfqId, 'v2', '   ')).rejects.toMatchObject(BAD)
  })
  it('let either of two tied lowest be chosen without a reason', async () => {
    const rfqId = await ask(await approved())
    await quote(rfqId, 'v1', 50)
    await quote(rfqId, 'v2', 50)
    expect((await call(rfqs.procRfqGet, buyer, { id: rfqId })).quotes.map((row: any) => row.lowest)).toEqual([true, true])
    await select(rfqId, 'v2')
    expect(doc(`rfqs/${rfqId}`).selection).toMatchObject({ vendorId: 'v2', by: buyer, at: expect.any(String) })
  })
  it('keep twenty revisions in order and refuse the next', async () => {
    const rfqId = await ask(await approved())
    for (let rate = 1; rate <= 21; rate++) await quote(rfqId, 'v1', rate)
    await expect(quote(rfqId, 'v1', 22)).rejects.toMatchObject(REFUSED)
    expect(doc(`quotes/${rfqId}_v1`).revisions.map((row: any) => row.lines[0].ratePaise)).toEqual(Array.from({ length: 20 }, (_, index) => index + 1))
  })
  it('refuse a stale revision, and a choice made on figures that changed since', async () => {
    const rfqId = await ask(await approved())
    await quote(rfqId, 'v1', 50)
    const seen = doc(`rfqs/${rfqId}`).version
    await quote(rfqId, 'v2', 40)
    await expect(quote(rfqId, 'v1', 60, { version: 9 })).rejects.toMatchObject(code('aborted'))
    await expect(call(rfqs.procRfqSelect, buyer, { id: rfqId, version: seen, quoteId: `${rfqId}_v1` })).rejects.toMatchObject(code('aborted'))
  })
  it('cannot choose a quote of another request', async () => {
    const requisitionId = await approved()
    const [one, two] = [await ask(requisitionId), await ask(requisitionId)]
    await quote(one, 'v1', 50)
    await expect(call(rfqs.procRfqSelect, buyer, { id: two, version: 1, quoteId: `${one}_v1` })).rejects.toMatchObject(code('not-found'))
  })
  describe('after the requisition is cancelled', () => {
    const cancelled = async () => {
      const requisitionId = await approved()
      const rfqId = await ask(requisitionId)
      await quote(rfqId, 'v1', 50)
      await call(reqs.procRequisitionCancel, buyer, { id: requisitionId, version: doc(`requisitions/${requisitionId}`).version, reason: 'r' })
      return { rfqId, requisitionId }
    }
    it('refuse a new quote', async () => expect(quote((await cancelled()).rfqId, 'v2', 40)).rejects.toMatchObject(REFUSED))
    it('refuse an award', async () => expect(select((await cancelled()).rfqId, 'v1')).rejects.toMatchObject(REFUSED))
    it('let the open quote request be cancelled', async () => {
      const { rfqId, requisitionId } = await cancelled()
      await ask(requisitionId, { id: rfqId, version: doc(`rfqs/${rfqId}`).version, cancel: true })
      expect(doc(`rfqs/${rfqId}`).status).toBe('cancelled')
    })
  })
  it('refuse to choose a vendor archived since quoting', async () => {
    const rfqId = await ask(await approved())
    await quote(rfqId, 'v1', 50)
    patch('crm_vendors/v1', { archived: true })
    await expect(select(rfqId, 'v1')).rejects.toMatchObject(REFUSED)
  })
})

describe('purchase orders', () => {
  it.each([[[]], [[L(), L(1)]], [[L(0)]], [[L(-1)]], [[L(NaN)]], [[L(1.0001)]], [[L(1, 0)]], [[L(1, -5)]], [[L(1, 1.5)]], [[L(1, NaN)]], [[L(1e9, 1e11)]], [[{ ...L(1), gstRateBp: 1.5 }]]])('refuse bad lines %#', async lines =>
    expect(saveOrder(await approved(), { lines })).rejects.toMatchObject(BAD))
  it('refuse items off the requisition, dead vendors and impossible dates', async () => {
    const requisitionId = await approved()
    for (const lines of [[L(1, 1, 'wire')], [null], [L(1, 1, null)]]) await expect(saveOrder(requisitionId, { lines })).rejects.toMatchObject(REFUSED)
    patch('crm_vendors/v2', { archived: true })
    for (const vendorId of ['v2', 'missing']) await expect(saveOrder(requisitionId, { vendorId })).rejects.toMatchObject(REFUSED)
    await expect(saveOrder(requisitionId, { deliveryDate: '2027-02-30' })).rejects.toMatchObject(BAD)
  })
  it('splits GST by state and leaves it out of the limit', async () => {
    patch('crm_vendors/v2', { state: 'Kerala' })
    const requisitionId = await approved()
    const local = await saveOrder(requisitionId, { lines: [L(5)] })
    const away = await saveOrder(requisitionId, { lines: [L(5)], vendorId: 'v2' })
    expect(doc(`purchase_orders/${local.id}`)).toMatchObject({ taxablePaise: 5000, totalPaise: 5900, tax: { cgst: 450, sgst: 450, igst: 0 } })
    const other = doc(`purchase_orders/${away.id}`)
    expect(other.totalPaise).toBe(5900)
    expect(other.tax.cgst + other.tax.sgst + other.tax.igst).toBe(900)
  })
  it('saved in parallel cannot both take what is left', async () => {
    const requisitionId = await approved()
    const retries = serialisable()
    const results = await Promise.allSettled([saveOrder(requisitionId, { lines: [L(6)] }), saveOrder(requisitionId, { lines: [L(6)] })])
    expect(results.map(row => row.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(retries()).toBeGreaterThan(0)
    const paths = [...fake.current!.docs.keys()].filter(path => path.startsWith('purchase_orders/'))
    expect(paths.filter(path => path.split('/').length === 2)).toHaveLength(1)
    expect(paths.filter(path => path.includes('/versions/'))).toHaveLength(1)
  })
  it('and a cancelled requisition cannot both go through in parallel', async () => {
    const requisitionId = await approved()
    serialisable()
    const results = await Promise.allSettled([saveOrder(requisitionId), call(reqs.procRequisitionCancel, buyer, { id: requisitionId, version: doc(`requisitions/${requisitionId}`).version, reason: 'r' })])
    expect(results.filter(row => row.status === 'fulfilled')).toHaveLength(1)
  })
  it('free their quantity when cancelled or rejected, but take it again on reopening', async () => {
    const requisitionId = await approved()
    const first = await saveOrder(requisitionId)
    await decide((await submit(first.id)).approvalId, 'reject')
    const second = await saveOrder(requisitionId)
    await expect(saveOrder(requisitionId, { id: first.id, version: 3 })).rejects.toMatchObject(REFUSED)
    await cancelOrder(second.id)
    await expect(saveOrder(requisitionId, { id: first.id, version: 3 })).resolves.toMatchObject({ status: 'draft' })
    await expect(cancelOrder(second.id)).rejects.toMatchObject(REFUSED)
  })
  it('cannot be edited while waiting, and an answer after cancelling changes nothing', async () => {
    const requisitionId = await approved()
    const { id } = await saveOrder(requisitionId)
    const { approvalId } = await submit(id)
    await expect(saveOrder(requisitionId, { id, version: 2, terms: 'x' })).rejects.toMatchObject(REFUSED)
    await cancelOrder(id)
    await expect(decide(approvalId)).rejects.toMatchObject(REFUSED)
    await decide(approvalId, 'reject')
    expect(doc(`purchase_orders/${id}`).status).toBe('cancelled')
  })
  it('check vendor and tolerance again when approved', async () => {
    const requisitionId = await approved()
    patch('procurement_settings/main', { qtyTolerancePct: 10, amountTolerancePct: 10 })
    const { id } = await saveOrder(requisitionId, { lines: [L(11)] })
    const { approvalId } = await submit(id)
    patch('crm_vendors/v1', { archived: true })
    await expect(decide(approvalId)).rejects.toMatchObject(REFUSED)
    patch('crm_vendors/v1', { archived: false })
    patch('procurement_settings/main', { qtyTolerancePct: 0 })
    await expect(decide(approvalId)).rejects.toMatchObject(REFUSED)
    expect(doc(`purchase_orders/${id}`).status).toBe('pending-approval')
  })
  it('stay approved for terms or date, and return to draft for a price change with the same total', async () => {
    const requisitionId = await approved()
    const id = await approvedOrder(requisitionId)
    await expect(saveOrder(requisitionId, { id, version: 3, terms: 'net 30', deliveryDate: '2027-02-28' })).resolves.toMatchObject({ status: 'approved' })
    await expect(saveOrder(requisitionId, { id, version: 4 })).resolves.toMatchObject({ status: 'approved' })
    expect(doc(`purchase_orders/${id}`)).toMatchObject({ terms: 'net 30', approvalId: expect.any(String) })
    await expect(saveOrder(requisitionId, { id, version: 5, lines: [L(5, 2000)] })).resolves.toMatchObject({ status: 'draft' })
    expect(doc(`purchase_orders/${id}`).approvalId).toBeUndefined()
    expect((await versions(id)).map((row: any) => [row.revision, row.terms, row.lines[0].ratePaise])).toEqual([[1, '', 1000], [2, 'net 30', 1000], [3, 'net 30', 1000], [4, 'net 30', 2000]])
  })
  it('keep the quote request when a save omits it, and its vendor rule', async () => {
    const requisitionId = await approved()
    const rfqId = await ask(requisitionId)
    await quote(rfqId, 'v1', 50)
    await expect(saveOrder(requisitionId, { rfqId })).rejects.toMatchObject(REFUSED)
    await select(rfqId, 'v1')
    const { id } = await saveOrder(requisitionId, { rfqId })
    await expect(saveOrder(requisitionId, { id, version: 1, vendorId: 'v2' })).rejects.toMatchObject(REFUSED)
    await saveOrder(requisitionId, { id, version: 1 })
    expect(doc(`purchase_orders/${id}`).rfqId).toBe(rfqId)
  })
  it('refuse a stale save, submit and cancel', async () => {
    const requisitionId = await approved()
    const { id } = await saveOrder(requisitionId)
    await expect(saveOrder(requisitionId, { id })).rejects.toMatchObject(code('aborted'))
    for (const fn of [orders.procOrderSubmit, orders.procOrderCancel]) await expect(call(fn, buyer, { id, version: 9, reason: 'r' })).rejects.toMatchObject(code('aborted'))
    await expect(call(orders.procOrderCancel, buyer, { id, version: 1, reason: ' ' })).rejects.toMatchObject(BAD)
  })
  it('keep every revision in order, with no cap', async () => {
    const requisitionId = await approved()
    const { id } = await saveOrder(requisitionId)
    for (let version = 1; version < 55; version++) await saveOrder(requisitionId, { id, version })
    expect((await versions(id)).map((row: any) => row.revision)).toEqual(Array.from({ length: 55 }, (_, index) => index + 1))
    expect(doc(`purchase_orders/${id}/versions/1`)).toMatchObject({ revision: 1, vendorId: 'v1', by: buyer })
    expect(doc(`purchase_orders/${id}`).versions).toBeUndefined()
  })
  it('show their revisions only to people who may view procurement', async () => {
    const { id } = await saveOrder(await approved())
    await expect(raw(orders.procOrderVersions, { data: { id } })).rejects.toMatchObject(code('unauthenticated'))
    await expect(call(orders.procOrderVersions, 'exe@x.com', { id })).rejects.toMatchObject(DENIED)
    await expect(raw(orders.procOrderVersions, { auth: authed('adm@x.com', { portalPartnerId: 'p' }), data: { id } })).rejects.toMatchObject(DENIED)
  })
  it('with 100 lines, 80-letter names and full terms still fit a Firestore document at fifty revisions', async () => {
    const lines = Array.from({ length: 100 }, (_, index) => ({ itemId: `itemitemitemitem${1000 + index}`, qty: 1, estRatePaise: 1000 }))
    for (const line of lines) put(`proc_items/${line.itemId}`, { name: 'Ordinary cement, 53 grade, 50 kg bag'.padEnd(80, '.'), categoryId: 'civil', unitId: 'bag', active: true, version: 1 })
    const requisitionId = await approved(lines)
    const mine = lines.map(line => L(1, 1000, line.itemId))
    const { id } = await saveOrder(requisitionId, { lines: mine, terms: 't'.repeat(2000) })
    for (let version = 1; version < 50; version++) await saveOrder(requisitionId, { id, version, lines: mine, terms: 't'.repeat(2000) })
    // Firestore's published sizes: text is bytes + 1, a number 8, a field name bytes + 1.
    const size = (value: unknown): number => typeof value === 'string' ? Buffer.byteLength(value) + 1 : typeof value === 'number' ? 8 : Array.isArray(value) ? value.reduce((sum: number, row) => sum + size(row), 0)
      : value && typeof value === 'object' ? Object.entries(value).reduce((sum, [key, row]) => sum + key.length + 1 + size(row), 0) : 1
    expect(size(doc(`purchase_orders/${id}`))).toBeLessThan(1_048_576)
  })
  describe('split over one requisition', () => {
    const banded = (upTo: number) => {
      const step = (role: string) => [{ kind: 'role', role }]
      put('shared_documents/crm_settings', { doc: { approvals: { chains: { 'purchase-order': [{ upTo, steps: step('executive') }, { upTo: null, steps: step('admin') }] } } } })
    }
    const asks = async (id: string) => doc(`approvals/${(await submit(id)).approvalId}`).approverRoles
    const half = async (requisitionId: string) => (await saveOrder(requisitionId, { lines: [L(5)] })).id as string
    it('take the approver of all live orders together, drafts included', async () => {
      banded(11_799)
      const requisitionId = await approved()
      const ids = [await half(requisitionId), await half(requisitionId)]
      for (const id of ids) expect(await asks(id)).toEqual(['admin'])
      expect(doc(`purchase_orders/${ids[0]}`).totalPaise).toBe(5900)
    })
    it('take the smaller band when the total is exactly its limit', async () => {
      banded(11_800)
      const requisitionId = await approved()
      const ids = [await half(requisitionId), await half(requisitionId)]
      for (const id of ids) expect(await asks(id)).toEqual(['executive'])
    })
    it('count an approved order, but not a cancelled one or one on another requisition', async () => {
      banded(6000)
      const requisitionId = await approved()
      await half(await approved())
      const first = await half(requisitionId)
      const { approvalId } = await submit(first)
      expect(doc(`approvals/${approvalId}`).approverRoles).toEqual(['executive'])
      await decide(approvalId)
      const second = await half(requisitionId)
      expect(await asks(second)).toEqual(['admin'])
      for (const id of [first, second]) await cancelOrder(id)
      expect(await asks(await half(requisitionId))).toEqual(['executive'])
    })
  })
  it('are not approved on a request raised for another vendor after a failed submit', async () => {
    const requisitionId = await approved()
    const { id } = await saveOrder(requisitionId)
    const { db } = fake.current!
    const plain = db.doc
    let failed = false
    db.doc = path => {
      const ref = plain(path)
      return { ...ref, update: async data => { if ('approvalId' in data && !failed) { failed = true; throw new Error('unavailable') } return ref.update(data) } }
    }
    await expect(submit(id)).rejects.toThrow('unavailable')
    expect(doc(`purchase_orders/${id}`).status).toBe('draft')
    await saveOrder(requisitionId, { id, version: 2, vendorId: 'v2' })
    const { approvalId } = await submit(id)
    expect(doc(`approvals/${approvalId}`).log[0].note).toMatch(/to v2, revision 2/)
  })
})

import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// C3 edge cases: diff-by-id writes, batching, created handling, execEmail defaults, unit id parity, guarded status, subscriptions.
const fs = vi.hoisted(() => {
  const batch = { set: vi.fn(), update: vi.fn(), delete: vi.fn(), commit: vi.fn(async () => undefined) }
  const transaction = { get: vi.fn(), set: vi.fn(), update: vi.fn(), delete: vi.fn() }
  return {
    batch,
    transaction,
    collection: vi.fn((_db: unknown, name: string) => ({ collection: name })),
    doc: vi.fn((_db: unknown, name: string, id: string) => ({ path: `${name}/${id}` })),
    getDoc: vi.fn(),
    onSnapshot: vi.fn(() => () => undefined),
    query: vi.fn((target: unknown, ...constraints: unknown[]) => ({ target, constraints })),
    where: vi.fn((...args: unknown[]) => ({ where: args })),
    serverTimestamp: vi.fn(() => 'SERVER_TS'),
    writeBatch: vi.fn(() => batch),
    runTransaction: vi.fn(async (_db: unknown, work: (tx: typeof transaction) => unknown) => work(transaction)),
  }
})
vi.mock('firebase/firestore', () => fs)
vi.mock('../firebase', () => ({ db: {} }))

const { accessFrom, normaliseUnitNo, planChanges, rowsToDoc, subscribeRecords, subscriptionsFor, writePlan, hasChanges, ownEmailOf, StaleRecordError } = await import('./crmCollections')
const { RECORD_STORES } = await import('./records')

const lead = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: `Lead ${id}`, phone: '9876543210', email: '', source: 'Website', budget: 1, project: 'Regal Park', status: 'new', exec: 'E', city: 'X', created: '2026-01-01T00:00:00.000Z', ...extra })
const unitRow = (id: string, extra: Record<string, unknown> = {}) => ({ id, project: 'Regal Park', unitNo: id.toUpperCase(), status: 'Available', plotArea: 100, ...extra })
const docOf = (id: 'leads' | 'inventory', rows: Array<Record<string, unknown>>) => rowsToDoc(id, rows.map(({ id: rowId, ...data }) => ({ id: String(rowId), data })))
const ids = (role: string, perms?: unknown, email = 'x@y.com') => subscriptionsFor(accessFrom(email, role, perms)).map(item => `${item.id}${item.ownEmail ? '*' : ''}`)

beforeEach(() => vi.clearAllMocks())

describe('normaliseUnitNo parity with firestore.rules normUnit', () => {
  it.each([
    ['A 1/2/3', 'a1-2-3'],
    ['V 1 &/2', 'v1--2'],
    ['Villa  51', 'villa51'],
    ['VILLA-07', 'villa-07'],
    ['', ''],
  ])('%s -> %s', (input, output) => expect(normaliseUnitNo(input)).toBe(output))
})

describe('planChanges edges', () => {
  const before = docOf('leads', [lead('a'), lead('b'), lead('c')])

  it('empty before and empty after -> no writes', () => {
    const empty = RECORD_STORES.leads.empty
    const plan = planChanges('leads', empty, empty, 'me@x.com')
    expect(hasChanges(plan)).toBe(false)
  })
  it('add, change and remove in one step: only the three touched records are written', () => {
    let after = RECORD_STORES.leads.add(before, lead('d'))
    after = RECORD_STORES.leads.patch(after, 'b', { city: 'Mysuru' })
    after = RECORD_STORES.leads.remove(after, 'c')
    const plan = planChanges('leads', before, after, null)
    expect(plan.creates.map(item => item.docId)).toEqual(['d'])
    expect(plan.updates).toEqual([{ docId: 'b', fields: { city: 'Mysuru' } }])
    expect(plan.deletes).toEqual(['c'])
  })
  it('a patch that sets the same value writes nothing', () => {
    expect(hasChanges(planChanges('leads', before, RECORD_STORES.leads.patch(before, 'a', { city: 'X' }), null))).toBe(false)
  })
  it('created is a server timestamp on create even when the row already carries a created string', () => {
    const plan = planChanges('leads', before, RECORD_STORES.leads.add(before, lead('n', { created: '1999-01-01T00:00:00.000Z' })), null)
    expect(plan.creates[0].fields.created).toBe('SERVER_TS')
  })
  it('created is never in an update, even when it is the only change', () => {
    const plan = planChanges('leads', before, RECORD_STORES.leads.patch(before, 'a', { created: '2030-01-01T00:00:00.000Z' }), null)
    expect(plan.updates).toEqual([])
  })
  it('execEmail on create: own email when missing, empty when no own email, an explicit value is kept', () => {
    const add = (row: Record<string, unknown>, own: string | null) => planChanges('leads', before, RECORD_STORES.leads.add(before, row), own).creates[0].fields.execEmail
    expect(add(lead('n1'), 'me@x.com')).toBe('me@x.com')
    expect(add(lead('n2'), null)).toBe('')
    expect(add(lead('n3', { execEmail: 'other@x.com' }), null)).toBe('other@x.com')
  })
  it('reassigning a lead writes only execEmail (and exec)', () => {
    const owned = docOf('leads', [lead('a', { execEmail: 'e1@x.com' })])
    const plan = planChanges('leads', owned, RECORD_STORES.leads.patch(owned, 'a', { execEmail: 'e2@x.com', exec: 'E2' }), null)
    expect(plan.updates).toEqual([{ docId: 'a', fields: { execEmail: 'e2@x.com', exec: 'E2' } }])
  })
  it('a unit edit without a status change carries no guard', () => {
    const units = docOf('inventory', [unitRow('v-1')])
    const plan = planChanges('inventory', units, RECORD_STORES.inventory.patch(units, 'v-1', { plotArea: 120 }), null)
    expect(plan.updates).toEqual([{ docId: 'v-1', fields: { plotArea: 120 } }])
  })
  it('a new unit with a unitNo that normalises to empty is not created', () => {
    const units = docOf('inventory', [])
    const plan = planChanges('inventory', units, RECORD_STORES.inventory.add(units, unitRow('z', { unitNo: '   ' })), null)
    expect(plan.creates.every(item => item.docId !== '')).toBe(true)
  })
  it('a new unit gets an empty execEmail string so the rules createOk check passes', () => {
    const units = docOf('inventory', [])
    const plan = planChanges('inventory', units, RECORD_STORES.inventory.add(units, unitRow('x', { unitNo: 'Villa 9' })), null)
    expect(plan.creates[0]).toMatchObject({ docId: 'villa9', fields: { execEmail: '', created: 'SERVER_TS' } })
  })
})

describe('writePlan edges', () => {
  const ops = (n: number) => Array.from({ length: n }, (_, i) => ({ docId: `d${i}`, fields: { i } }))

  it('exactly 400 operations -> one batch; 401 mixed creates/updates/deletes -> two', async () => {
    await writePlan('leads', { creates: ops(400), updates: [], deletes: [] })
    expect(fs.batch.commit).toHaveBeenCalledTimes(1)
    fs.batch.commit.mockClear()
    await writePlan('leads', { creates: ops(200), updates: ops(100), deletes: ops(101).map(item => item.docId) })
    expect(fs.batch.commit).toHaveBeenCalledTimes(2)
    expect(fs.batch.set).toHaveBeenCalledTimes(600)
    expect(fs.batch.update).toHaveBeenCalledTimes(100)
    expect(fs.batch.delete).toHaveBeenCalledTimes(101)
  })
  it('an empty plan commits nothing', async () => {
    await writePlan('leads', { creates: [], updates: [], deletes: [] })
    expect(fs.writeBatch).not.toHaveBeenCalled()
  })
  it('a failed batch commit rejects the write', async () => {
    fs.batch.commit.mockRejectedValueOnce(new Error('permission-denied'))
    await expect(writePlan('leads', { creates: ops(1), updates: [], deletes: [] })).rejects.toThrow('permission-denied')
  })
  it('guarded unit: a deleted stored unit is stale too', async () => {
    fs.transaction.get.mockResolvedValueOnce({ exists: () => false, data: () => undefined })
    await expect(writePlan('inventory', { creates: [], updates: [{ docId: 'v-1', fields: { status: 'Booked' }, guardStatus: 'Available' }], deletes: [] })).rejects.toBeInstanceOf(StaleRecordError)
    expect(fs.transaction.update).not.toHaveBeenCalled()
  })
  it('guarded units: one stale unit aborts the whole transaction (no partial writes)', async () => {
    fs.transaction.get
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ status: 'Available' }) })
      .mockResolvedValueOnce({ exists: () => true, data: () => ({ status: 'Sold' }) })
    const plan = { creates: ops(1), updates: [{ docId: 'v-1', fields: { status: 'Booked' }, guardStatus: 'Available' }, { docId: 'v-2', fields: { status: 'Booked' }, guardStatus: 'Available' }], deletes: [] }
    await expect(writePlan('inventory', plan)).rejects.toBeInstanceOf(StaleRecordError)
    expect(fs.transaction.set).not.toHaveBeenCalled()
    expect(fs.transaction.update).not.toHaveBeenCalled()
  })
  it('unit edits without a status change use a plain batch, not a transaction', async () => {
    await writePlan('inventory', { creates: [], updates: [{ docId: 'v-1', fields: { plotArea: 1 } }], deletes: [] })
    expect(fs.runTransaction).not.toHaveBeenCalled()
    expect(fs.batch.commit).toHaveBeenCalledTimes(1)
  })
  it('a status change is still guarded when the same save touches more than 400 units', async () => {
    fs.transaction.get.mockResolvedValue({ exists: () => true, data: () => ({ status: 'Booked' }) })
    const plan = { creates: ops(400), updates: [{ docId: 'v-1', fields: { status: 'Booked' }, guardStatus: 'Available' }], deletes: [] }
    await expect(writePlan('inventory', plan)).rejects.toBeInstanceOf(StaleRecordError)
    fs.transaction.get.mockReset()
  })
})

describe('subscriptions edges', () => {
  it('an unknown or empty role only gets units', () => {
    expect(ids('')).toEqual(['inventory'])
    expect(ids('intern')).toEqual(['inventory'])
  })
  it('malformed permissions fall back to defaults', () => {
    expect(ids('executive', { ownOnlyRoles: 'executive', crmReadRoles: [1, 2] })).toEqual(['leads*', 'deals*', 'visits*', 'tasks*', 'inventory'])
    expect(ids('hr', null)).toEqual(['inventory'])
  })
  it('accounts made own-only: leads filtered, payments never filtered', () => {
    expect(ids('accounts', { ownOnlyRoles: ['accounts'] })).toEqual(['leads*', 'deals*', 'visits*', 'tasks*', 'payments', 'inventory'])
  })
  it('crmReadRoles without manager: manager keeps payments and units only', () => {
    expect(ids('manager', { crmReadRoles: ['admin'] })).toEqual(['payments', 'inventory'])
  })
  it('own email is lower-cased for the filter; owner is never own-only', () => {
    expect(ownEmailOf(accessFrom('Exec@X.com', 'executive', undefined))).toBe('exec@x.com')
    expect(ownEmailOf(accessFrom('info@sterlitee.com', 'executive', undefined))).toBeNull()
    expect(ownEmailOf(null)).toBeNull()
  })
  it('an own email on a payments or units subscription adds no execEmail filter', () => {
    subscribeRecords({ id: 'payments', ownEmail: 'me@x.com' }, () => undefined, () => undefined)
    subscribeRecords({ id: 'inventory', ownEmail: 'me@x.com' }, () => undefined, () => undefined)
    expect(fs.where).not.toHaveBeenCalled()
  })
})

describe('useSharedDocuments wiring (source)', () => {
  const source = readFileSync(new URL('../auth/useSharedDocuments.ts', import.meta.url), 'utf8')
  const config = readFileSync(new URL('../config.ts', import.meta.url), 'utf8')
  it("DATA_SOURCE switch exists and 'shared' keeps every document on shared_documents", () => {
    expect(config).toMatch(/DATA_SOURCE:\s*'shared'\s*\|\s*'collections'/)
    expect(source).toMatch(/COLLECTIONS\s*\?\s*DOCUMENT_IDS\.filter\(id => !isRecordId\(id\)\)\s*:\s*DOCUMENT_IDS/)
    expect(source).toMatch(/isCollectionId = \(id: DocumentId\): id is RecordId => COLLECTIONS && isRecordId\(id\)/)
  })
  it('a failed record write reverts to the last server snapshot, shows the booked message for a stale villa and rethrows', () => {
    const block = source.slice(source.indexOf('const updateRecords'), source.indexOf('const update = useCallback'))
    expect(block).toMatch(/showRecords\(id, server\)/)
    expect(block).toMatch(/error instanceof StaleRecordError \? '[^']+' : SAVE_FAILED/)
    expect(block).toMatch(/throw error/)
  })
  it('update returns the queued promise (so callers can await and see rejections)', () => {
    expect(source).toMatch(/const update = useCallback\(<K extends DocumentId>\(id: K, mutation: Mutation<K>\): Promise<void>/)
    expect(source).toMatch(/return enqueue\(\(\) => sync\(/)
  })
  it('subscriptions come from subscriptionsFor(access), so roles outside crmReadRoles never subscribe', () => {
    expect(source).toMatch(/access \? subscriptionsFor\(access\) : \[\]/)
  })
})

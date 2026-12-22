import { beforeEach, describe, expect, it, vi } from 'vitest'

const fs = vi.hoisted(() => {
  const batch = { set: vi.fn(), update: vi.fn(), delete: vi.fn(), commit: vi.fn(async () => undefined) }
  const transaction = { get: vi.fn(), set: vi.fn(), update: vi.fn(), delete: vi.fn() }
  return {
    batch,
    transaction,
    collection: vi.fn((_db: unknown, name: string) => ({ collection: name })),
    doc: vi.fn((_db: unknown, name: string, id: string) => ({ path: `${name}/${id}` })),
    getDoc: vi.fn(),
    onSnapshot: vi.fn(),
    query: vi.fn((target: unknown, ...constraints: unknown[]) => ({ target, constraints })),
    where: vi.fn((...args: unknown[]) => ({ where: args })),
    serverTimestamp: vi.fn(() => 'SERVER_TS'),
    writeBatch: vi.fn(() => batch),
    runTransaction: vi.fn(async (_db: unknown, work: (tx: typeof transaction) => unknown) => work(transaction)),
  }
})
vi.mock('firebase/firestore', () => fs)
vi.mock('../firebase', () => ({ db: {} }))

const { accessFrom, bookUnitTransaction, chunks, normaliseUnitNo, planChanges, rowsToDoc, subscribeRecords, subscriptionsFor, writePlan, StaleRecordError } = await import('./crmCollections')
const { RECORD_STORES } = await import('./records')

const lead = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: `Lead ${id}`, phone: '9876543210', email: '', source: 'Website', budget: 1, project: 'Regal Park', status: 'new', exec: 'E', city: 'X', created: '2026-01-01T00:00:00.000Z', ...extra })
const docOf = (id: 'leads' | 'inventory', rows: Array<Record<string, unknown>>) => rowsToDoc(id, rows.map(({ id: rowId, ...data }) => ({ id: String(rowId), data })))

beforeEach(() => vi.clearAllMocks())

describe('normaliseUnitNo', () => {
  it('lower-cases, drops spaces, maps / and & to -', () => {
    expect(normaliseUnitNo('V-12')).toBe('v-12')
    expect(normaliseUnitNo('A 1/2 & B')).toBe('a1-2-b')
  })
})

describe('subscriptionsFor', () => {
  const ids = (role: string, perms?: unknown, email = 'x@y.com') => subscriptionsFor(accessFrom(email, role, perms)).map(item => `${item.id}${item.ownEmail ? '*' : ''}`)
  it('executive: own-filtered leads/deals/visits/tasks, units, no payments', () => {
    expect(ids('executive')).toEqual(['leads*', 'deals*', 'visits*', 'tasks*', 'inventory'])
  })
  it('manager and admin see everything unfiltered', () => {
    expect(ids('manager')).toEqual(['leads', 'deals', 'visits', 'tasks', 'payments', 'inventory'])
    expect(ids('admin')).toHaveLength(6)
  })
  it('hr only gets units; accounts gets payments but not own-filtered', () => {
    expect(ids('hr')).toEqual(['inventory'])
    expect(ids('accounts')).toEqual(['leads', 'deals', 'visits', 'tasks', 'payments', 'inventory'])
  })
  it('honours ownOnlyRoles and crmReadRoles from settings', () => {
    expect(ids('manager', { ownOnlyRoles: ['manager'] })[0]).toBe('leads*')
    expect(ids('executive', { ownOnlyRoles: [] })[0]).toBe('leads')
    expect(ids('hr', { crmReadRoles: ['hr'] })).toEqual(['leads', 'deals', 'visits', 'tasks', 'inventory'])
  })
  it('owner always reads everything', () => {
    expect(ids('', undefined, 'INFO@sterlitee.com')).toHaveLength(6)
  })
  it('queries add where(execEmail == me) only for own-only subscriptions', () => {
    fs.onSnapshot.mockReturnValue(() => undefined)
    subscribeRecords({ id: 'leads', ownEmail: 'me@x.com' }, () => undefined, () => undefined)
    expect(fs.where).toHaveBeenCalledWith('execEmail', '==', 'me@x.com')
    fs.where.mockClear()
    subscribeRecords({ id: 'inventory', ownEmail: null }, () => undefined, () => undefined)
    expect(fs.where).not.toHaveBeenCalled()
  })
})

describe('team-only subscriptions', () => {
  const subs = (role: string, security: unknown, email = 'lead@x.com', perms?: unknown) => subscriptionsFor(accessFrom(email, role, perms, security))
  const on = { teamOnlyRoles: ['manager', 'executive', 'admin'] }

  it('filters leads, deals, visits and tasks by visibleTo; units and payments are not filtered', () => {
    expect(subs('manager', on)).toEqual([
      ...['leads', 'deals', 'visits', 'tasks'].map(id => ({ id, ownEmail: 'lead@x.com', team: true })),
      { id: 'payments', ownEmail: null }, { id: 'inventory', ownEmail: null },
    ])
  })
  it('never limits admin or the owner, and own-only roles keep the execEmail filter', () => {
    for (const list of [subs('admin', on), subs('manager', on, 'info@sterlitee.com')]) expect(list.every(item => item.ownEmail === null && !item.team)).toBe(true)
    expect(subs('executive', on)[0]).toEqual({ id: 'leads', ownEmail: 'lead@x.com' })
  })
  it('changes nothing when the list is empty, missing or names other roles', () => {
    const before = subscriptionsFor(accessFrom('lead@x.com', 'manager', undefined))
    for (const security of [undefined, {}, { teamOnlyRoles: [] }, { teamOnlyRoles: 'manager' }, { teamOnlyRoles: ['accounts'] }]) expect(subs('manager', security)).toEqual(before)
  })
  it('queries visibleTo array-contains for a team subscription', () => {
    fs.onSnapshot.mockReturnValue(() => undefined)
    subscribeRecords({ id: 'deals', ownEmail: 'lead@x.com', team: true }, () => undefined, () => undefined)
    expect(fs.where).toHaveBeenCalledWith('visibleTo', 'array-contains', 'lead@x.com')
  })
  it('never writes visibleTo back', () => {
    const before = docOf('leads', [{ ...lead('a'), visibleTo: ['lead@x.com'] }])
    expect(planChanges('leads', docOf('leads', []), before, null).creates[0].fields).not.toHaveProperty('visibleTo')
    expect(RECORD_STORES.leads.withoutServer({ visibleTo: 'x', name: 'n' })).toEqual({ name: 'n' })
  })
})

describe('rowsToDoc', () => {
  it('uses doc id, converts Timestamps, keeps execEmail and new lead fields', () => {
    const doc = docOf('leads', [{ ...lead('a'), created: { toDate: () => new Date('2026-02-02T00:00:00Z') }, execEmail: 'e@x.com', budgetRange: '1-2Cr', needsVerification: true }])
    expect(doc.added[0]).toMatchObject({ id: 'a', created: '2026-02-02T00:00:00.000Z', execEmail: 'e@x.com', budgetRange: '1-2Cr', needsVerification: 1 })
  })
})

describe('planChanges', () => {
  const before = docOf('leads', [lead('a'), lead('b')])
  it('no change, no writes', () => {
    expect(planChanges('leads', before, before, null)).toEqual({ creates: [], updates: [], deletes: [] })
  })
  it('add -> create with server created and execEmail fallback', () => {
    const plan = planChanges('leads', before, RECORD_STORES.leads.add(before, lead('c')), 'me@x.com')
    expect(plan.creates).toHaveLength(1)
    expect(plan.creates[0].docId).toBe('c')
    expect(plan.creates[0].fields).toMatchObject({ created: 'SERVER_TS', execEmail: 'me@x.com' })
    expect(plan.creates[0].fields).not.toHaveProperty('id')
    expect(plan.updates).toEqual([])
  })
  it('patch -> only changed fields, never created', () => {
    const plan = planChanges('leads', before, RECORD_STORES.leads.patch(before, 'a', { city: 'Y', created: '2030-01-01T00:00:00.000Z' }), null)
    expect(plan.updates).toEqual([{ docId: 'a', fields: { city: 'Y' } }])
  })
  it('lead phone edit refreshes phoneKey; other edits do not touch it; creates set it', () => {
    const edited = planChanges('leads', before, RECORD_STORES.leads.patch(before, 'a', { phone: '+91 98765-43211' }), null)
    expect(edited.updates).toEqual([{ docId: 'a', fields: { phone: '+91 98765-43211', phoneKey: '9876543211' } }])
    expect(planChanges('leads', before, RECORD_STORES.leads.patch(before, 'a', { city: 'Z' }), null).updates[0].fields).not.toHaveProperty('phoneKey')
    expect(planChanges('leads', before, RECORD_STORES.leads.add(before, lead('c')), null).creates[0].fields.phoneKey).toBe('9876543210')
  })
  it('edits send only changed fields, so server-only fields (legacy, migratedAt, phoneKey) on the doc survive', () => {
    const deals = rowsToDoc('deals', [{ id: 'D1', data: { unit: 'V', unitId: 'u', customer: 'C', value: 5, exec: 'E', stage: 'Enquiry', project: 'Regal Park', created: '2026-01-01T00:00:00.000Z', legacy: true, needsVerification: true, migratedAt: '2026-12-01T00:00:00.000Z' } }])
    expect(deals.added[0]).toMatchObject({ legacy: 1, needsVerification: 1 })
    expect(deals.added[0]).not.toHaveProperty('migratedAt')
    const plan = planChanges('deals', deals, RECORD_STORES.deals.patch(deals, 'D1', { value: 9 }), null)
    expect(plan.updates).toEqual([{ docId: 'D1', fields: { value: 9 } }])
    expect(plan.creates).toEqual([])
  })
  it('the writer uses batch.update (never set) for changed docs', async () => {
    await writePlan('leads', { creates: [], updates: [{ docId: 'a', fields: { city: 'Y' } }], deletes: [] })
    expect(fs.batch.update).toHaveBeenCalledWith({ path: 'crm_leads/a' }, { city: 'Y' })
    expect(fs.batch.set).not.toHaveBeenCalled()
  })
  it('a removed lead is never deleted from the database', () => {
    expect(planChanges('leads', before, RECORD_STORES.leads.remove(before, 'b'), null).deletes).toEqual([])
  })
  it('remove -> delete (other collections)', () => {
    const units = docOf('inventory', [{ id: 'u1', project: 'Regal Park', unitNo: 'V-1', status: 'Available', plotArea: 100 }])
    expect(planChanges('inventory', units, RECORD_STORES.inventory.remove(units, 'u1'), null).deletes).toEqual(['u1'])
  })
  it('new unit gets normalised doc id; status change carries a guard', () => {
    const units = docOf('inventory', [{ id: 'u1', project: 'Regal Park', unitNo: 'V-1', status: 'Available', plotArea: 100 }])
    const created = planChanges('inventory', units, RECORD_STORES.inventory.add(units, { id: 'x', project: 'Regal Park', unitNo: 'A 1/2', status: 'Available', plotArea: 5 }), null)
    expect(created.creates[0].docId).toBe('a1-2')
    const booked = planChanges('inventory', units, RECORD_STORES.inventory.patch(units, 'u1', { status: 'Booked', dealId: 'D' }), null)
    expect(booked.updates[0]).toMatchObject({ docId: 'u1', guardStatus: 'Available' })
  })
})

describe('writePlan', () => {
  it('chunks to at most 400 operations per batch', async () => {
    expect(chunks(Array.from({ length: 900 }, (_, i) => i)).map(group => group.length)).toEqual([400, 400, 100])
    const creates = Array.from({ length: 850 }, (_, i) => ({ docId: `d${i}`, fields: {} }))
    await writePlan('leads', { creates, updates: [], deletes: [] })
    expect(fs.batch.commit).toHaveBeenCalledTimes(3)
    expect(fs.batch.set).toHaveBeenCalledTimes(850)
  })
  it('unit status change runs in a transaction and fails when stored status differs', async () => {
    const plan = { creates: [], updates: [{ docId: 'v-1', fields: { status: 'Booked' }, guardStatus: 'Available' }], deletes: [] }
    fs.transaction.get.mockResolvedValueOnce({ exists: () => true, data: () => ({ status: 'Booked' }) })
    await expect(writePlan('inventory', plan)).rejects.toBeInstanceOf(StaleRecordError)
    expect(fs.transaction.update).not.toHaveBeenCalled()
    fs.transaction.get.mockResolvedValueOnce({ exists: () => true, data: () => ({ status: 'Available' }) })
    await writePlan('inventory', plan)
    expect(fs.transaction.update).toHaveBeenCalledWith({ path: 'crm_units/v-1' }, { status: 'Booked' })
  })
})

describe('bookUnitTransaction', () => {
  const input = { unitId: 'v-1', bookable: ['Available'], unitPatch: { status: 'Booked', dealId: 'D1' }, dealId: 'D1', deal: { customer: 'C' }, leadId: 'L1', leadPatch: { status: 'sm-sold' } }
  it('writes unit, deal and lead together', async () => {
    fs.transaction.get.mockResolvedValueOnce({ exists: () => true, data: () => ({ status: 'Available' }) }).mockResolvedValueOnce({ exists: () => true, data: () => ({ execEmail: 'e@x.com' }) })
    expect(await bookUnitTransaction(input)).toBe('booked')
    expect(fs.transaction.update).toHaveBeenCalledTimes(2)
    expect(fs.transaction.set).toHaveBeenCalledWith({ path: 'crm_deals/D1' }, { customer: 'C', execEmail: 'e@x.com', created: 'SERVER_TS' })
  })
  it('is lost, with no writes, when the unit is no longer bookable', async () => {
    fs.transaction.get.mockResolvedValueOnce({ exists: () => true, data: () => ({ status: 'Booked' }) }).mockResolvedValueOnce({ exists: () => true, data: () => ({}) })
    expect(await bookUnitTransaction(input)).toBe('lost')
    expect(fs.transaction.set).not.toHaveBeenCalled()
  })
})

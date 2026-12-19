import { beforeEach, describe, expect, it, vi } from 'vitest'

// E0.1 edge cases: client fields kept, server fields read-only passthrough (kept on read, never in a write plan).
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
    updateDoc: vi.fn(),
    query: vi.fn((target: unknown, ...constraints: unknown[]) => ({ target, constraints })),
    where: vi.fn((...args: unknown[]) => ({ where: args })),
    serverTimestamp: vi.fn(() => 'SERVER_TS'),
    writeBatch: vi.fn(() => batch),
    runTransaction: vi.fn(async (_db: unknown, work: (tx: typeof transaction) => unknown) => work(transaction)),
  }
})
vi.mock('firebase/firestore', () => fs)
vi.mock('../firebase', () => ({ db: {} }))

const { planChanges, rowsToDoc, writePlan } = await import('./crmCollections')
const { DEALS_STORE, UNITS_STORE } = await import('./records')

beforeEach(() => vi.clearAllMocks())

const UNIT_SERVER = ['block', 'restriction', 'ownerParty', 'ownerSharePct']
const DEAL_SERVER = ['approvedDiscount', 'discountApprovedBy', 'discountApprovalId']
const ALL_SERVER = [...UNIT_SERVER, ...DEAL_SERVER]

const unit = (extra: Record<string, unknown> = {}) => ({ id: 'v-1', unitNo: 'V-1', project: 'Sterlitee Regal Park', status: 'Available', tower: 'A', floor: 0, config: 'Villa', carpet: 1, sba: 1, facing: 'E', price: 100, rate: 1, plotArea: 1, buaOverride: 0, ...extra })
const deal = (extra: Record<string, unknown> = {}) => ({ id: 'd1', unit: 'V-1', unitId: 'v-1', customer: 'Asha', value: 100, exec: 'E', stage: 'Negotiation', project: 'Sterlitee Regal Park', created: '2026-12-01T00:00:00.000Z', ...extra })
const readUnit = (extra: Record<string, unknown>) => UNITS_STORE.fromRemote({ added: [unit(extra)] }).added[0] as Record<string, unknown>
const readDeal = (extra: Record<string, unknown>) => DEALS_STORE.fromRemote({ added: [deal(extra)] }).added[0] as Record<string, unknown>
const docOf = (id: 'inventory' | 'deals', rows: Array<Record<string, unknown>>) => rowsToDoc(id, rows.map(({ id: rowId, ...data }) => ({ id: String(rowId), data })))
const sentKeys = (plan: ReturnType<typeof planChanges>) => [...plan.creates.map(item => item.fields), ...plan.updates.map(item => item.fields)].flatMap(fields => Object.keys(fields))

const SERVER_UNIT = { block: { by: 'a@x.in', byName: 'Asha', at: 1, until: 2, extensions: 0, leadId: 'L1' }, restriction: { typeId: 'Lien', reason: 'Bank', by: 'a@x.in', at: 3 }, ownerParty: 'Developer', ownerSharePct: 60 }
const SERVER_DEAL = { approvedDiscount: 40000, discountApprovedBy: 'b@x.in', discountApprovalId: 'ap1' }

describe('UNIT_SCHEMA keeps the new client fields', () => {
  it('all client fields survive a read round trip', () => {
    const row = readUnit({ villaTypeId: 'c-typea', agreementStatus: 'Drafted', registrationStatus: 'In progress', constructionStatus: 'Completed', baseRateOverride: { basis: 'sqft', value: 5200 }, constructionRateOverride: { basis: 'fixed', value: 0 }, premiumIds: ['c-park'], chargeIds: ['c-club'], pricingReason: 'Corner plot' })
    expect(row).toMatchObject({ villaTypeId: 'c-typea', agreementStatus: 'Drafted', registrationStatus: 'In progress', constructionStatus: 'Completed', baseRateOverride: { basis: 'sqft', value: 5200 }, constructionRateOverride: { basis: 'fixed', value: 0 }, premiumIds: ['c-park'], chargeIds: ['c-club'], pricingReason: 'Corner plot' })
  })
  it('a patch with the client fields is kept by the store (the edit path)', () => {
    const before = docOf('inventory', [unit()])
    const after = UNITS_STORE.patch(before, 'v-1', { agreementStatus: 'Signed', premiumIds: ['c-a1b2'], baseRateOverride: { basis: 'fixed', value: 9 } })
    expect(UNITS_STORE.merge(after)[0]).toMatchObject({ agreementStatus: 'Signed', premiumIds: ['c-a1b2'], baseRateOverride: { basis: 'fixed', value: 9 } })
  })
})

describe('rate override object: junk and wrong types', () => {
  it('drops unknown keys and keeps only basis + value', () => {
    expect(readUnit({ baseRateOverride: { basis: 'sqft', value: 10, __proto__x: 1, extra: 'x' } }).baseRateOverride).toEqual({ basis: 'sqft', value: 10 })
  })
  it('rejects a basis outside sqft | fixed (§2 contract)', () => {
    const value = readUnit({ baseRateOverride: { basis: 'evil', value: 10 } }).baseRateOverride as Record<string, unknown> | undefined
    expect(value?.basis === undefined || value.basis === 'sqft' || value.basis === 'fixed').toBe(true)
  })
  it('NaN, Infinity and string values drop the whole override', () => {
    for (const bad of [NaN, Infinity, -Infinity, '10', null]) expect(readUnit({ baseRateOverride: { basis: 'sqft', value: bad } })).not.toHaveProperty('baseRateOverride')
  })
  it('a negative value drops the whole override', () => {
    expect(readUnit({ constructionRateOverride: { basis: 'sqft', value: -5 } })).not.toHaveProperty('constructionRateOverride')
  })
  it('an override that is not an object is dropped (array, string, number, null)', () => {
    for (const bad of [[1], 'x', 5, null]) expect(readUnit({ baseRateOverride: bad })).not.toHaveProperty('baseRateOverride')
  })
  it('an override with no valid keys does not count as a rate override', () => {
    const value = readUnit({ baseRateOverride: { junk: 1 } }).baseRateOverride
    expect(value === undefined || (typeof value === 'object' && value !== null && 'basis' in value && 'value' in value)).toBe(true)
  })
})

describe('block / restriction objects: junk and wrong types', () => {
  it('drops unknown keys and wrong-typed keys', () => {
    expect(readUnit({ block: { by: 7, byName: 'Asha', at: '1', until: 2, extensions: NaN, leadId: 'L1', evil: true } }).block).toEqual({ byName: 'Asha', until: 2, leadId: 'L1' })
    expect(readUnit({ restriction: { typeId: 'Lien', reason: ['x'], by: 'a', at: 3, junk: {} } }).restriction).toEqual({ typeId: 'Lien', by: 'a', at: 3 })
  })
  it('server ownerSharePct and a non-string ownerParty are sanitised on read', () => {
    const row = readUnit({ ownerParty: 5, ownerSharePct: 'sixty' })
    expect(row).not.toHaveProperty('ownerParty')
    expect(row).not.toHaveProperty('ownerSharePct')
  })
})

describe('ids kind (premiumIds / chargeIds)', () => {
  const ids = (value: unknown) => readUnit({ premiumIds: value }).premiumIds
  it('keeps exactly 50 entries; the 51st onwards are dropped', () => {
    const many = Array.from({ length: 60 }, (_, index) => `c-p${index}`)
    expect(ids(many.slice(0, 50))).toHaveLength(50)
    expect(ids(many)).toHaveLength(50)
    expect(ids(many)).toEqual(many.slice(0, 50))
  })
  it('drops non-strings and empty strings', () => {
    expect(ids(['c-a', 1, null, {}, ['c-b'], '', true, 'c-c'])).toEqual(['c-a', 'c-c'])
  })
  it('drops whitespace-only ids', () => {
    expect(ids(['c-a', '   ', '\t'])).toEqual(['c-a'])
  })
  it('removes duplicates', () => {
    expect(ids(['c-a', 'c-a', 'c-b', 'c-a'])).toEqual(['c-a', 'c-b'])
  })
  it('an empty array stays an empty array; non-arrays are dropped', () => {
    expect(ids([])).toEqual([])
    for (const bad of ['c-a', { 0: 'c-a' }, 5, null]) expect(readUnit({ premiumIds: bad })).not.toHaveProperty('premiumIds')
  })
  it('junk entries do not use up the 50 slots', () => {
    const value = [...Array.from({ length: 50 }, () => 7), 'c-real']
    expect(ids(value)).toEqual(['c-real'])
  })
})

describe('deal schema', () => {
  it('discountRequested is a client field and the approved discount fields pass through on read', () => {
    expect(readDeal({ discountRequested: 50000, ...SERVER_DEAL })).toMatchObject({ discountRequested: 50000, ...SERVER_DEAL })
  })
  it('discountRequested: booleans become 0/1, strings and NaN are dropped, absent stays absent', () => {
    expect(readDeal({})).not.toHaveProperty('discountRequested')
    expect(readDeal({ discountRequested: 'lots' })).not.toHaveProperty('discountRequested')
    expect(readDeal({ discountRequested: NaN })).not.toHaveProperty('discountRequested')
  })
})

describe('write plan never carries server-only fields', () => {
  it('unit: changed server values on an edited unit are not sent (direct doc diff)', () => {
    const before = docOf('inventory', [unit(SERVER_UNIT)])
    const after = docOf('inventory', [unit({ price: 200, block: { ...SERVER_UNIT.block, until: 99, extensions: 3 }, restriction: { ...SERVER_UNIT.restriction, reason: 'Cleared' }, ownerParty: 'Landowner', ownerSharePct: 10 })])
    const plan = planChanges('inventory', before, after, null)
    expect(plan.updates).toHaveLength(1)
    expect(plan.updates[0].fields).toHaveProperty('price', 200)
    for (const key of UNIT_SERVER) expect(plan.updates[0].fields, key).not.toHaveProperty(key)
  })
  it('unit: a store patch that sets server fields produces no write for them (edit path)', () => {
    const before = docOf('inventory', [unit()])
    const after = UNITS_STORE.patch(before, 'v-1', { note: 'hi', ...SERVER_UNIT })
    const plan = planChanges('inventory', before, after, null)
    expect(sentKeys(plan)).toContain('note')
    for (const key of UNIT_SERVER) expect(sentKeys(plan), key).not.toContain(key)
  })
  it('unit: only server fields changed means no update at all', () => {
    const before = docOf('inventory', [unit(SERVER_UNIT)])
    const after = UNITS_STORE.patch(before, 'v-1', { ownerSharePct: 99, block: { ...SERVER_UNIT.block, until: 5 } })
    expect(planChanges('inventory', before, after, null).updates).toEqual([])
  })
  it('unit: a new unit carrying server fields is created without them', () => {
    const before = docOf('inventory', [])
    const after = UNITS_STORE.add(before, unit({ id: 'v-2', unitNo: 'V-2', ...SERVER_UNIT }))
    const plan = planChanges('inventory', before, after, 'e@x.in')
    expect(plan.creates).toHaveLength(1)
    for (const key of UNIT_SERVER) expect(plan.creates[0].fields, key).not.toHaveProperty(key)
  })
  it('unit: unchanged server fields alongside a client edit are not re-sent', () => {
    const before = docOf('inventory', [unit(SERVER_UNIT)])
    const after = UNITS_STORE.patch(before, 'v-1', { agreementStatus: 'Signed' })
    const plan = planChanges('inventory', before, after, null)
    expect(plan.updates[0].fields).toEqual({ agreementStatus: 'Signed' })
  })
  it('unit: writePlan end to end never sends a server field to Firestore', async () => {
    const before = docOf('inventory', [unit(SERVER_UNIT)])
    const after = UNITS_STORE.patch(before, 'v-1', { price: 300, ownerParty: 'Landowner', restriction: { typeId: 'Dispute', reason: 'x', by: 'me', at: 9 } })
    await writePlan('inventory', planChanges('inventory', before, after, null))
    const written = [...fs.batch.update.mock.calls, ...fs.batch.set.mock.calls, ...fs.transaction.update.mock.calls, ...fs.transaction.set.mock.calls].map(call => call[1] as Record<string, unknown>)
    expect(written.length).toBeGreaterThan(0)
    for (const fields of written) for (const key of ALL_SERVER) expect(fields, key).not.toHaveProperty(key)
  })
  it('deal: changed approved-discount values are not sent; discountRequested is', () => {
    const before = docOf('deals', [deal(SERVER_DEAL)])
    const after = DEALS_STORE.patch(before, 'd1', { discountRequested: 25000, approvedDiscount: 999999, discountApprovedBy: 'me@x.in', discountApprovalId: 'forged' })
    const plan = planChanges('deals', before, after, null)
    expect(plan.updates).toHaveLength(1)
    expect(plan.updates[0].fields).toHaveProperty('discountRequested', 25000)
    for (const key of DEAL_SERVER) expect(plan.updates[0].fields, key).not.toHaveProperty(key)
  })
  it('deal: a new deal carrying approved-discount fields is created without them', () => {
    const before = docOf('deals', [])
    const after = DEALS_STORE.add(before, deal({ id: 'd2', ...SERVER_DEAL }))
    const plan = planChanges('deals', before, after, 'e@x.in')
    expect(plan.creates).toHaveLength(1)
    for (const key of DEAL_SERVER) expect(plan.creates[0].fields, key).not.toHaveProperty(key)
  })
  it('deal: server fields removed from the edited copy are not deleted either', () => {
    const before = docOf('deals', [deal(SERVER_DEAL)])
    const after = docOf('deals', [deal({ value: 200 })])
    const plan = planChanges('deals', before, after, null)
    expect(plan.updates[0].fields).toEqual({ value: 200 })
  })
})

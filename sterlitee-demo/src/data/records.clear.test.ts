import { beforeEach, describe, expect, it, vi } from 'vitest'

// records.ts / crmCollections.ts edge cases: numeric strings, cleanIds, clearing optional fields, server-only fields, updatedBy.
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
    deleteField: vi.fn(() => 'DELETE_FIELD'),
    writeBatch: vi.fn(() => batch),
    runTransaction: vi.fn(async (_db: unknown, work: (tx: typeof transaction) => unknown) => work(transaction)),
  }
})
vi.mock('firebase/firestore', () => fs)
vi.mock('../firebase', () => ({ db: {} }))

const { planChanges, writePlan } = await import('./crmCollections')
const { LEADS_STORE, DEALS_STORE, UNITS_STORE, RECORD_STORES } = await import('./records')
const { cleanIds, toNumber } = await import('../../functions/src/crm/unitPricingInput')

type Row = Record<string, unknown>
type Doc = ReturnType<typeof UNITS_STORE.fromRemote>
const DELETE = 'DELETE_FIELD'

const UNIT_OPTIONAL: Row = {
  rera: 'R-1', soldBy: 'Ravi', dimension: '30x40', plc: 'Corner', plot1: 'P1', plot2: 'P2', note: 'n', leadId: 'L1', dealId: 'D1', execEmail: 'e@x.com', placeholder: 1,
  villaTypeId: 'c-typea', agreementStatus: 'Signed', registrationStatus: 'Done', constructionStatus: 'Started', baseRateOverride: { basis: 'sqft', value: 5000 },
  constructionRateOverride: { basis: 'fixed', value: 100 }, premiumIds: ['c-park'], chargeIds: ['c-club'], pricingReason: 'why',
}
const UNIT_SERVER: Row = { block: { by: 'a@x.com', at: 1, until: 2 }, restriction: { typeId: 't', reason: 'r', by: 'a@x.com', at: 1 }, ownerParty: 'landowner', ownerSharePct: 40 }
const unit = (extra: Row = {}): Row => ({ id: 'u1', unitNo: 'V-1', project: 'Sterlitee Regal Park', tower: 'A', floor: 1, config: '3BHK', carpet: 1000, sba: 1200, facing: 'East', price: 100, rate: 1, status: 'Available', plotArea: 200, buaOverride: 10, ...extra })

const LEAD_OPTIONAL: Row = {
  partner: 'P', altPhone: '9876543210', followUpDate: '2026-12-01', revisitDate: '2026-12-02', calledBy: 'c', visitHandledBy: 'v', cpName: 'cp', cpPhone: '1', execEmail: 'e@x.com',
  budgetRange: '1-2', needsVerification: 1, archived: 1, archivedAt: 'a', archivedBy: 'b', lossReason: 'l', lossCompetitor: 'c', lostAt: 'x', lossFrom: 'f', lastContactAt: 'z',
  score: 5, scoreBand: 'hot', scoreBandPin: 'hot', reassignReason: 'r',
}
const LEAD_SERVER: Row = { firstSource: 'Google', firstSourceAt: '2026-01-01', medium: 'cpc', campaign: 'c', adName: 'a', term: 't', landingPage: '/', referrer: 'r', registrations: [{ at: '2026-01-01', source: 'Web', campaign: '', button: '' }] }
const lead = (extra: Row = {}): Row => ({ id: 'l1', name: 'Asha', phone: '9876543210', email: 'a@x.com', project: 'Sterlitee Regal Park', status: 'New', exec: 'Ravi', city: 'Hyd', created: '2026-12-01', budget: 0, ...extra })

type Store = { fromRemote: (raw: unknown) => Doc; merge: (doc: Doc) => unknown[] }
const added = (store: Store, row: Row): Doc => store.fromRemote({ added: [row] })
const row0 = (store: Store, doc: Doc): Row => store.merge(doc)[0] as unknown as Row
const nulls = (keys: string[], value: null | undefined = null): Row => Object.fromEntries(keys.map(key => [key, value]))

beforeEach(() => vi.clearAllMocks())

describe('AC1: numeric strings for number fields, except the strict ones', () => {
  const readPrice = (raw: unknown) => (added(UNITS_STORE, unit({ price: raw })).added[0] as Row).price
  it('accepts plain and padded numeric strings', () => {
    expect(readPrice('12')).toBe(12)
    expect(readPrice(' 12 ')).toBe(12)
  })
  it('exponent strings read as their value', () => {
    expect(readPrice('1e3')).toBe(1000)
  })
  it('client reading matches the server toNumber for every edge string', () => {
    for (const raw of [' 12 ', '1e3', '0x10', '12abc', '-5', 'Infinity', '', '   ', '1,000'])
      expect(readPrice(raw), raw).toBe(Number.isFinite(toNumber(raw)) ? Math.min(Math.max(toNumber(raw), 0), 1e12) : 0)
  })
  it('hex strings are not read as numbers', () => {
    expect(readPrice('0x10')).not.toBe(16)
  })
  it('junk, Infinity and blanks are dropped (required number falls back to 0)', () => {
    for (const raw of ['12abc', 'Infinity', '-Infinity', 'NaN', '', '  ', '1,000']) expect(readPrice(raw), raw).toBe(0)
  })
  it('negative strings clamp to 0 like negative numbers', () => {
    expect(readPrice('-5')).toBe(0)
    expect(readPrice(-5)).toBe(0)
  })
  it('a numeric string in a patch updates a non-strict number field', () => {
    const doc = UNITS_STORE.patch(added(UNITS_STORE, unit()), 'u1', { price: ' 2500 ' })
    expect(row0(UNITS_STORE, doc).price).toBe(2500)
  })
  it('a junk string in a patch leaves a number field alone (no clear, no 0)', () => {
    const doc = UNITS_STORE.patch(added(UNITS_STORE, unit({ placeholder: 1 })), 'u1', { price: '12abc', placeholder: 'abc' })
    expect(row0(UNITS_STORE, doc)).toMatchObject({ price: 100, placeholder: 1 })
  })
  it('buaOverride is strict: a numeric string is refused, a number kept', () => {
    expect((added(UNITS_STORE, unit({ buaOverride: '12' })).added[0] as Row).buaOverride).toBe(0)
    expect((added(UNITS_STORE, unit({ buaOverride: 12 })).added[0] as Row).buaOverride).toBe(12)
    const doc = UNITS_STORE.patch(added(UNITS_STORE, unit({ buaOverride: 10 })), 'u1', { buaOverride: '99' })
    expect(row0(UNITS_STORE, doc).buaOverride).toBe(10)
  })
  it('ownerSharePct is strict: a numeric string is dropped on read', () => {
    expect(added(UNITS_STORE, unit({ ownerSharePct: '40' })).added[0]).not.toHaveProperty('ownerSharePct')
    expect((added(UNITS_STORE, unit({ ownerSharePct: 40 })).added[0] as Row).ownerSharePct).toBe(40)
  })
  it('approvedDiscount is strict: a numeric string is dropped on read', () => {
    const read = (value: unknown) => DEALS_STORE.fromRemote({ added: [{ id: 'd1', customer: 'Asha', stage: 'Enquiry', created: '2026-12-01', approvedDiscount: value }] }).added[0] as Row
    expect(read('40000')).not.toHaveProperty('approvedDiscount')
    expect(read(40000).approvedDiscount).toBe(40000)
  })
  it('optional non-strict numbers accept strings too (lead score)', () => {
    const doc = LEADS_STORE.patch(added(LEADS_STORE, lead()), 'l1', { score: '7' })
    expect(row0(LEADS_STORE, doc).score).toBe(7)
  })
})

describe('AC2: readIds uses the shared cleanIds', () => {
  const ids = (value: unknown) => (added(UNITS_STORE, unit({ premiumIds: value })).added[0] as Row).premiumIds
  it('matches cleanIds for duplicates, blanks, non-strings, padding and long ids', () => {
    for (const value of [['a', 'a', ' b ', '', 7, null], [], ['x'.repeat(500)], Array.from({ length: 80 }, (_, index) => `id${index}`)]) expect(ids(value)).toEqual(cleanIds(value))
  })
  it('a non-array is absent, like cleanIds returning undefined', () => {
    for (const value of ['a', 5, { 0: 'a' }, null]) expect(ids(value)).toBeUndefined()
  })
})

describe('AC3: an optional field sent as null or undefined is cleared', () => {
  it('a null marker travels in the remote patch for a non-added row', () => {
    const doc = UNITS_STORE.patch(UNITS_STORE.empty, 'remote1', { note: null })
    expect(doc.updated.remote1).toEqual({ note: null })
    expect(UNITS_STORE.toRemote(doc).updated.remote1).toEqual({ note: null })
  })
  it('undefined (key present) is a clear too; a missing key is not', () => {
    expect(UNITS_STORE.patch(UNITS_STORE.empty, 'r', { note: undefined }).updated.r).toEqual({ note: null })
    expect(UNITS_STORE.patch(UNITS_STORE.empty, 'r', { price: 5 }).updated.r).toEqual({ price: 5 })
  })
  it('an invalid value is not a clear (bad deal email keeps the old one)', () => {
    const doc = DEALS_STORE.patch(DEALS_STORE.fromRemote({ added: [{ id: 'd1', customer: 'Asha', stage: 'Enquiry', created: '2026-12-01', email: 'a@x.com' }] }), 'd1', { email: 'not-an-email' })
    expect((DEALS_STORE.merge(doc)[0] as unknown as Row).email).toBe('a@x.com')
  })
  it('clearing every optional unit field removes them all from the row and plans deleteField for each', () => {
    const before = added(UNITS_STORE, unit(UNIT_OPTIONAL))
    const after = UNITS_STORE.patch(before, 'u1', nulls(Object.keys(UNIT_OPTIONAL)))
    const row = row0(UNITS_STORE, after)
    for (const key of Object.keys(UNIT_OPTIONAL)) expect(row, key).not.toHaveProperty(key)
    const plan = planChanges('inventory', before, after, null)
    expect(plan.updates).toHaveLength(1)
    for (const key of Object.keys(UNIT_OPTIONAL)) expect(plan.updates[0].fields[key], key).toBe(DELETE)
  })
  it('clearing every optional unit field with undefined does the same', () => {
    const before = added(UNITS_STORE, unit(UNIT_OPTIONAL))
    const after = UNITS_STORE.patch(before, 'u1', nulls(Object.keys(UNIT_OPTIONAL), undefined))
    const plan = planChanges('inventory', before, after, null)
    for (const key of Object.keys(UNIT_OPTIONAL)) expect(plan.updates[0].fields[key], key).toBe(DELETE)
  })
  it('clearing every optional lead field plans deleteField for each', () => {
    const before = added(LEADS_STORE, lead(LEAD_OPTIONAL))
    const after = LEADS_STORE.patch(before, 'l1', nulls(Object.keys(LEAD_OPTIONAL)))
    const plan = planChanges('leads', before, after, null)
    expect(plan.updates).toHaveLength(1)
    for (const key of Object.keys(LEAD_OPTIONAL).filter(key => key !== 'archived')) expect(plan.updates[0].fields[key], key).toBe(DELETE)
  })
  it('clearing lead archived un-archives it (false is accepted in place of deleteField)', () => {
    // Decided: the 0/1 -> boolean conversion turns the clear into false, which reads as not archived.
    const before = added(LEADS_STORE, lead({ archived: 1 }))
    const plan = planChanges('leads', before, LEADS_STORE.patch(before, 'l1', { archived: null }), null)
    expect(plan.updates[0].fields.archived).toBe(false)
  })
  it('clearing a field that was never set plans nothing', () => {
    const before = added(UNITS_STORE, unit())
    const after = UNITS_STORE.patch(before, 'u1', { note: null })
    expect(planChanges('inventory', before, after, null).updates).toEqual([])
  })
  it('the deleteField sentinel reaches the Firestore update (writePlan does not strip it)', async () => {
    const before = added(UNITS_STORE, unit({ note: 'n' }))
    const plan = planChanges('inventory', before, UNITS_STORE.patch(before, 'u1', { note: null }), null)
    await writePlan('inventory', plan)
    expect(fs.batch.update).toHaveBeenCalledWith(expect.objectContaining({ path: expect.stringMatching(/\/u1$/) }), expect.objectContaining({ note: DELETE }))
  })
  it('a null marker followed by a set in the same session ends with the new value (added row)', () => {
    let doc = added(UNITS_STORE, unit({ note: 'old' }))
    const before = doc
    doc = UNITS_STORE.patch(doc, 'u1', { note: null })
    doc = UNITS_STORE.patch(doc, 'u1', { note: 'new' })
    expect(row0(UNITS_STORE, doc).note).toBe('new')
    expect(planChanges('inventory', before, doc, null).updates[0].fields.note).toBe('new')
  })
  it('a null marker followed by a set in the same session ends with the new value (remote patch)', () => {
    let doc = UNITS_STORE.patch(UNITS_STORE.empty, 'r', { note: null })
    doc = UNITS_STORE.patch(doc, 'r', { note: 'new' })
    expect(doc.updated.r).toEqual({ note: 'new' })
  })
  it('a set followed by a clear keeps the marker in the remote patch', () => {
    let doc = UNITS_STORE.patch(UNITS_STORE.empty, 'r', { note: 'x' })
    doc = UNITS_STORE.patch(doc, 'r', { note: null })
    expect(doc.updated.r).toEqual({ note: null })
  })
  describe('offline queued patches (localStorage round-trip)', () => {
    const store = new Map<string, string>()
    beforeEach(() => {
      store.clear()
      vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value), removeItem: (key: string) => store.delete(key) })
    })
    it('a queued marker survives a reload', () => {
      UNITS_STORE.writeLocal(UNITS_STORE.patch(UNITS_STORE.empty, 'r', { note: null, premiumIds: null }))
      expect(UNITS_STORE.readLocal().updated.r).toEqual({ note: null, premiumIds: null })
    })
    it('a queued marker then a new value after reload ends with the value', () => {
      UNITS_STORE.writeLocal(UNITS_STORE.patch(UNITS_STORE.empty, 'r', { note: null }))
      const next = UNITS_STORE.patch(UNITS_STORE.readLocal(), 'r', { note: 'back' })
      UNITS_STORE.writeLocal(next)
      expect(UNITS_STORE.readLocal().updated.r).toEqual({ note: 'back' })
    })
    it('a queued clear on an added row is applied before the reload and stays cleared', () => {
      UNITS_STORE.writeLocal(UNITS_STORE.patch(added(UNITS_STORE, unit({ note: 'n' })), 'u1', { note: null }))
      expect(UNITS_STORE.readLocal().added[0]).not.toHaveProperty('note')
    })
    it('a queued marker for a required field is never produced', () => {
      UNITS_STORE.writeLocal(UNITS_STORE.patch(UNITS_STORE.empty, 'r', { unitNo: null, note: 'n' }))
      expect(UNITS_STORE.readLocal().updated.r).toEqual({ note: 'n' })
    })
    it('a hand-edited queue with a marker on a server-only field is not honoured', () => {
      store.set('sterlitee.inventory', JSON.stringify({ added: [], updated: { r: { block: null, ownerParty: null, note: 'n' } }, removed: [] }))
      expect(UNITS_STORE.readLocal().updated.r).toEqual({ note: 'n' })
    })
  })
})

describe('AC4: required, server-only and custom fields are never cleared', () => {
  it('lead name, phone and project sent as null are ignored', () => {
    const before = added(LEADS_STORE, lead())
    for (const key of ['name', 'phone', 'project']) {
      expect(LEADS_STORE.patch(before, 'l1', { [key]: null })).toBe(before)
      expect(LEADS_STORE.patch(before, 'l1', { [key]: undefined })).toBe(before)
      expect(LEADS_STORE.clearable.has(key), key).toBe(false)
    }
  })
  it('a required name sent as blank is ignored', () => {
    const before = added(LEADS_STORE, lead())
    expect(row0(LEADS_STORE, LEADS_STORE.patch(before, 'l1', { name: '  ' })).name).toBe('Asha')
  })
  it('unit unitNo and non-optional numbers are never clearable', () => {
    for (const key of ['unitNo', 'project', 'price', 'buaOverride', 'status']) expect(UNITS_STORE.clearable.has(key), key).toBe(false)
  })
  it('unit server-only fields (block, restriction, ownerParty, ownerSharePct) are not clearable and a null patch is a no-op', () => {
    const before = added(UNITS_STORE, unit(UNIT_SERVER))
    for (const key of Object.keys(UNIT_SERVER)) {
      expect(UNITS_STORE.clearable.has(key), key).toBe(false)
      expect(UNITS_STORE.patch(before, 'u1', { [key]: null }), key).toBe(before)
    }
  })
  it('planChanges never deletes a unit server-only field even if the row lost it', () => {
    const before = added(UNITS_STORE, unit(UNIT_SERVER))
    const after = added(UNITS_STORE, unit({ note: 'changed' }))
    const plan = planChanges('inventory', before, after, null)
    for (const key of Object.keys(UNIT_SERVER)) expect(plan.updates[0].fields, key).not.toHaveProperty(key)
  })
  it('writePlan strips server-only fields from a hand-built plan, including a delete sentinel', async () => {
    await writePlan('inventory', { creates: [], updates: [{ docId: 'u1', fields: { block: DELETE, ownerSharePct: 1, note: 'n' } }], deletes: [] })
    const fields = fs.batch.update.mock.calls[0][1] as Row
    expect(fields).toEqual({ note: 'n' })
  })
  it('deal server-only fields (approvedDiscount, discountApprovedBy, discountApprovalId) are never cleared or written', () => {
    const before = DEALS_STORE.fromRemote({ added: [{ id: 'd1', customer: 'Asha', stage: 'Enquiry', created: '2026-12-01', value: 900000, approvedDiscount: 40000, discountApprovedBy: 'b@x.com', discountApprovalId: 'a0' }] })
    for (const key of ['approvedDiscount', 'discountApprovedBy', 'discountApprovalId']) {
      expect(DEALS_STORE.clearable.has(key), key).toBe(false)
      expect(DEALS_STORE.patch(before, 'd1', { [key]: null }), key).toBe(before)
    }
    const after = DEALS_STORE.patch(before, 'd1', { approvedDiscount: 1, value: 800000 })
    expect(planChanges('deals', before, after, null).updates[0].fields).toEqual({ value: 800000 })
  })
  it('lead server-written source fields (firstSource …) are not clearable', () => {
    for (const key of ['firstSource', 'firstSourceAt', 'medium', 'campaign', 'adName', 'term', 'landingPage', 'referrer']) expect(LEADS_STORE.clearable.has(key), key).toBe(false)
  })
  it('lead registrations (server-written) are not clearable', () => {
    expect(LEADS_STORE.clearable.has('registrations')).toBe(false)
  })
  it('a lead patch clearing firstSource does not plan a deleteField for it', () => {
    const before = added(LEADS_STORE, lead(LEAD_SERVER))
    const after = LEADS_STORE.patch(before, 'l1', { firstSource: null, registrations: null })
    const fields = planChanges('leads', before, after, null).updates[0]?.fields ?? {}
    expect(fields).not.toHaveProperty('firstSource')
    expect(fields).not.toHaveProperty('registrations')
  })
  it('custom sent as null is ignored; custom values are never cleared by the null-marker path', () => {
    const before = added(UNITS_STORE, unit({ custom: { colour: 'red' } }))
    expect(UNITS_STORE.clearable.has('custom')).toBe(false)
    expect(UNITS_STORE.patch(before, 'u1', { custom: null })).toBe(before)
    expect(row0(UNITS_STORE, UNITS_STORE.patch(before, 'u1', { custom: undefined })).custom).toEqual({ colour: 'red' })
  })
  it('created is never deleted even though rows drop it before diffing', () => {
    const before = added(LEADS_STORE, lead())
    const after = LEADS_STORE.patch(before, 'l1', { city: 'Pune' })
    expect(planChanges('leads', before, after, null).updates[0].fields).not.toHaveProperty('created')
  })
  it('every store: clearable never includes a required or server-only key', () => {
    for (const [id, store] of Object.entries(RECORD_STORES)) for (const key of store.serverOnly) expect(store.clearable.has(key), `${id}.${key}`).toBe(false)
  })
})

describe('inventory updatedBy stamping', () => {
  it('a unit change carries the editor email', () => {
    const before = added(UNITS_STORE, unit())
    const plan = planChanges('inventory', before, UNITS_STORE.patch(before, 'u1', { price: 200 }), null, 'ed@x.com')
    expect(plan.updates[0].fields).toMatchObject({ price: 200, updatedBy: 'ed@x.com' })
  })
  it('a clear-only unit change is stamped too', () => {
    const before = added(UNITS_STORE, unit({ note: 'n' }))
    const plan = planChanges('inventory', before, UNITS_STORE.patch(before, 'u1', { note: null }), null, 'ed@x.com')
    expect(plan.updates[0].fields).toEqual({ note: DELETE, updatedBy: 'ed@x.com' })
  })
  it('no change, no stamp and no update', () => {
    const before = added(UNITS_STORE, unit())
    expect(planChanges('inventory', before, before, null, 'ed@x.com').updates).toEqual([])
  })
  it('no editor email, no stamp', () => {
    const before = added(UNITS_STORE, unit())
    expect(planChanges('inventory', before, UNITS_STORE.patch(before, 'u1', { price: 200 }), null).updates[0].fields).not.toHaveProperty('updatedBy')
  })
  it('creates are not stamped, and other collections (deals) are not stamped', () => {
    const plan = planChanges('inventory', UNITS_STORE.empty, added(UNITS_STORE, unit()), 'own@x.com', 'ed@x.com')
    expect(plan.creates[0].fields).not.toHaveProperty('updatedBy')
    const before = DEALS_STORE.fromRemote({ added: [{ id: 'd1', customer: 'Asha', stage: 'Enquiry', created: '2026-12-01', value: 1 }] })
    expect(planChanges('deals', before, DEALS_STORE.patch(before, 'd1', { value: 2 }), null, 'ed@x.com').updates[0].fields).not.toHaveProperty('updatedBy')
  })
  it('a client cannot forge updatedBy through a patch', () => {
    const before = added(UNITS_STORE, unit())
    const plan = planChanges('inventory', before, UNITS_STORE.patch(before, 'u1', { price: 200, updatedBy: 'forged@x.com' }), null, 'ed@x.com')
    expect(plan.updates[0].fields.updatedBy).toBe('ed@x.com')
  })
})

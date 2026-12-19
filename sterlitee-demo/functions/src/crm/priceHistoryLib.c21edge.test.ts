import { beforeEach, describe, expect, it, vi } from 'vitest'
import { diffRates, diffUnit, priceOnDate, toEntries, type PriceHistoryEntry } from './priceHistoryLib'
import type { PriceLine, Rates } from './pricingLib'
import { sanitizeRates } from './ratesLib'

// C2.1 edge cases. The trigger section drives functions/src/priceHistory.ts through a fake Firestore.
const fake = vi.hoisted(() => {
  type Data = Record<string, unknown>
  const docs = new Map<string, Data>()
  const state = { failAt: -1, failCode: 14, calls: 0 }
  const ref = (path: string) => ({
    create: async (data: Data) => {
      state.calls += 1
      if (state.calls === state.failAt) throw Object.assign(new Error('UNAVAILABLE'), { code: state.failCode })
      if (docs.has(path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 })
      for (const value of Object.values(data)) if (value === undefined) throw new Error('Cannot use "undefined" as a Firestore value')
      docs.set(path, structuredClone(data))
    },
  })
  return { docs, state, handlers: {} as Record<string, (event: unknown) => Promise<void>>, db: { doc: ref } }
})
vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts' } }))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (path: string, handler: (event: unknown) => Promise<void>) => { fake.handlers[path] = handler; return handler } }))
await import('../priceHistory')

const LINE: PriceLine = { id: 'corner', label: 'Corner', basis: 'fixed', amount: 100, taxable: false }
const RATES: Rates = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150, gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000,
  maintenanceRate: 4, maintenanceMonths: 24, corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [{ dimension: '30 X 50', facing: 'East', bua: 3000 }, { dimension: '30 X 40', facing: 'West', bua: 2400 }], sizes: [], plc: [{ type: 'East', rate: 500 }],
  premiums: [LINE],
}
const EVENT_TIME = '2026-12-18T10:00:00.000Z'
const event = (before: unknown, after: unknown, params: Record<string, string> = {}, id = 'E1') =>
  ({ id, time: EVENT_TIME, params, data: { before: { data: () => before ?? undefined }, after: { data: () => after ?? undefined } } })
const rows = () => [...fake.docs.entries()].map(([path, data]) => ({ path, ...data })) as Array<Record<string, unknown>>
const fireRates = (before: unknown, after: unknown, id = 'E1') => fake.handlers['shared_documents/rates'](event(before, after, {}, id))
const fireUnit = (before: unknown, after: unknown, id = 'E1') => fake.handlers['crm_units/{unitId}'](event(before, after, { unitId: 'U1' }, id))
const wrap = (rates: unknown) => ({ doc: { rates } })
beforeEach(() => { fake.docs.clear(); fake.state.failAt = -1; fake.state.calls = 0 })

describe('diffRates edges', () => {
  it('reports an added premium and a removed premium as separate rows, and a removed charge list', () => {
    const before: Rates = { ...RATES, charges: [{ id: 'legal-fee', label: 'Legal', basis: 'fixed', amount: 5, taxable: true }] }
    const after: Rates = { ...RATES, premiums: [{ ...LINE, id: 'park', label: 'Park' }], charges: undefined }
    expect(diffRates(before, after)).toEqual([
      { field: 'premium:corner', from: { amount: 100, basis: 'fixed', taxable: false }, to: null },
      { field: 'premium:park', from: null, to: { amount: 100, basis: 'fixed', taxable: false } },
      { field: 'charge:legal-fee', from: { amount: 5, basis: 'fixed', taxable: true }, to: null },
    ])
  })
  it('a premium with only its gstRate changed (or gstRate added) is a change; a label-only edit is not', () => {
    const withGst = (gstRate?: number): Rates => ({ ...RATES, premiums: [{ ...LINE, ...(gstRate === undefined ? {} : { gstRate }) }] })
    expect(diffRates(withGst(0.12), withGst(0.18))).toEqual([{ field: 'premium:corner', from: { amount: 100, basis: 'fixed', taxable: false, gstRate: 0.12 }, to: { amount: 100, basis: 'fixed', taxable: false, gstRate: 0.18 } }])
    expect(diffRates(withGst(), withGst(0.18))).toHaveLength(1)
    expect(diffRates(RATES, { ...RATES, premiums: [{ ...LINE, label: 'Corner plot' }] })).toEqual([])
  })
  it('far rows in another order are not a change; a changed value in a reordered table is exactly one change', () => {
    const reversed = [...RATES.far].reverse()
    expect(diffRates(RATES, { ...RATES, far: reversed })).toEqual([])
    expect(diffRates(RATES, { ...RATES, far: [{ ...reversed[0], bua: 2500 }, reversed[1]] })).toEqual([{ field: 'far:30 X 40 West', from: 2400, to: 2500 }])
  })
  it('far rows with a duplicated dimension+facing: reordering changes the price in force (pricing uses the first match), and history must show that value', () => {
    // pricingLib finds the FIRST matching FAR row, so swapping two duplicates really moves the BUA from 3000 to 3100.
    const dupBefore: Rates = { ...RATES, far: [{ dimension: '30 X 50', facing: 'East', bua: 3000 }, { dimension: '30 X 50', facing: 'East', bua: 3100 }] }
    const dupAfter: Rates = { ...RATES, far: [{ dimension: '30 X 50', facing: 'East', bua: 3100 }, { dimension: '30 X 50', facing: 'East', bua: 3000 }] }
    expect(diffRates(dupBefore, dupAfter)).toEqual([{ field: 'far:30 X 50 East', from: 3000, to: 3100 }])
  })
  it('plc keys with spaces are trimmed by sanitizing, so a padded key is not a change', () => {
    const padded = sanitizeRates({ ...RATES, plc: [{ type: '  East  ', rate: 500 }] })
    expect(diffRates(RATES, padded)).toEqual([])
  })
  it('plc keys differing only in case price the same (pricing matches case-insensitively), so they are not a change', () => {
    const lower = sanitizeRates({ ...RATES, plc: [{ type: 'east', rate: 500 }] })
    expect(diffRates(RATES, lower)).toEqual([])
  })
  it('NaN on both sides is not a change; a string or NaN figure voids the document, so it gives no history', () => {
    expect(diffRates({ ...RATES, legal: Number.NaN }, { ...RATES, legal: Number.NaN })).toEqual([])
    expect(sanitizeRates({ ...RATES, baseRate: '11000' })).toBeNull()
    expect(sanitizeRates({ ...RATES, baseRate: Number.NaN })).toBeNull()
    expect(diffRates(RATES, sanitizeRates({ ...RATES, baseRate: '11000' }))).toEqual([])
  })
  it('a missing side and an empty {} side never emit undefined (Firestore rejects undefined values)', () => {
    expect(diffRates(undefined, RATES)).toEqual([])
    expect(diffRates(RATES, undefined)).toEqual([])
    for (const change of [...diffRates({} as Rates, RATES), ...diffRates(RATES, {} as Rates)]) {
      expect(change.from, change.field).not.toBeUndefined()
      expect(change.to, change.field).not.toBeUndefined()
    }
  })
})

describe('diffUnit edges', () => {
  it('a cleared override (deleteField: before has it, after lacks it) is a change to null', () => {
    expect(diffUnit({ constructionRateOverride: { basis: 'sqft', value: 4500 }, buaOverride: 1200 }, {})).toEqual([
      { field: 'buaOverride', from: 1200, to: null },
      { field: 'constructionRateOverride', from: { basis: 'sqft', value: 4500 }, to: null },
    ])
  })
  it('switching basis with the same value is a change', () => {
    expect(diffUnit({ baseRateOverride: { basis: 'sqft', value: 12000 } }, { baseRateOverride: { basis: 'fixed', value: 12000 } })).toEqual([
      { field: 'baseRateOverride', from: { basis: 'sqft', value: 12000 }, to: { basis: 'fixed', value: 12000 } },
    ])
  })
  it('the same override with its keys in another order is not a change', () => {
    expect(diffUnit({ baseRateOverride: { basis: 'sqft', value: 12000 } }, { baseRateOverride: { value: 12000, basis: 'sqft' } })).toEqual([])
  })
  it('premiumIds read with cleanIds semantics: duplicates, padding and non-strings are not a change', () => {
    expect(diffUnit({ premiumIds: ['a'] }, { premiumIds: ['a', 'a'] })).toEqual([])
    expect(diffUnit({ premiumIds: ['a'] }, { premiumIds: [' a '] })).toEqual([])
    expect(diffUnit({ chargeIds: ['p'] }, { chargeIds: ['p', 5, ''] })).toEqual([])
    expect(diffUnit({ premiumIds: ['a'] }, { premiumIds: ['a', 'b'] })).toHaveLength(1)
  })
  it("plotArea '1500' (string) vs 1500 (number) is not a change; 1500 vs '1600' is", () => {
    expect(diffUnit({ plotArea: '1500' }, { plotArea: 1500 })).toEqual([])
    expect(diffUnit({ plotArea: 1500 }, { plotArea: '1600' })).toHaveLength(1)
  })
})

describe('priceOnDate edges', () => {
  const day = (n: number) => Date.UTC(2026, 11, n)
  const entry = (from: number, to: number, at: number, effectiveFrom?: number): PriceHistoryEntry =>
    toEntries([{ field: 'baseRate', from, to }], { scope: 'project', subjectId: 'rates', by: 'a', reason: 'r', at, effectiveFrom })[0]

  it('several changes effective the same date: the one saved last wins, whatever order they are stored in', () => {
    const list = [entry(11000, 12000, day(5) + 2000, day(10)), entry(10000, 11000, day(5) + 1000, day(10))]
    expect(priceOnDate(list, 'rates', 'baseRate', day(10))).toBe(12000)
    expect(priceOnDate(list, 'rates', 'baseRate', day(9))).toBe(10000)
  })
  it('a future-dated change followed by an immediate change: the later save is the price in force', () => {
    // Saved day 5: 10000 -> 11000 from day 20. Saved day 10: 11000 -> 12000 from day 10 (supersedes; the doc now reads 12000).
    const list = [entry(10000, 11000, day(5), day(20)), entry(11000, 12000, day(10))]
    expect(priceOnDate(list, 'rates', 'baseRate', day(3))).toBe(10000)
    expect(priceOnDate(list, 'rates', 'baseRate', day(25))).toBe(12000)
  })
  it('IST midnight boundary: 1 ms before an IST-midnight effective date is the old price, at it the new one', () => {
    const istMidnight = Date.parse('2027-01-01T00:00:00+05:30')
    const list = [entry(10000, 11000, day(18), istMidnight)]
    expect(priceOnDate(list, 'rates', 'baseRate', istMidnight - 1)).toBe(10000)
    expect(priceOnDate(list, 'rates', 'baseRate', istMidnight)).toBe(11000)
  })
  it('a date-only effective date as the Rates page stores it (Date.parse of the date input) is in force from IST midnight of that day', () => {
    // Rates.tsx: effectiveFrom = Date.parse('2027-01-01') -> 2027-01-01T00:00Z = 05:30 IST.
    const list = [entry(10000, 11000, day(18), Date.parse('2027-01-01'))]
    expect(priceOnDate(list, 'rates', 'baseRate', Date.parse('2027-01-01T00:00:00+05:30'))).toBe(11000)
  })
  it('unknown fields, empty history and prefixed table fields', () => {
    const list = [entry(10000, 11000, day(5)), ...toEntries([{ field: 'plc:East', from: 500, to: 600 }], { scope: 'project', subjectId: 'rates', by: '', reason: '', at: day(6) })]
    expect(priceOnDate(list, 'rates', 'noSuchField', day(20))).toBeUndefined()
    expect(priceOnDate(list, 'rates', '', day(20))).toBeUndefined()
    expect(priceOnDate([], 'rates', 'baseRate', day(20))).toBeUndefined()
    expect(priceOnDate(list, 'rates', 'plc:East', day(5))).toBe(500)
    expect(priceOnDate(list, 'rates', 'plc:East', day(6))).toBe(600)
  })
})

describe('priceHistoryRates: rates.lastChange edges', () => {
  const at = Date.parse(EVENT_TIME)
  it('lastChange.at unchanged while its reason/by changed: recorded without a reason', async () => {
    await fireRates(wrap({ ...RATES, lastChange: { by: 'a@x.com', reason: 'Old', at: 5 } }), wrap({ ...RATES, legal: 1, lastChange: { by: 'b@x.com', reason: 'New', at: 5 } }))
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toMatchObject({ field: 'legal', by: '', reason: '' })
  })
  it('lastChange.at in the future (client clock): entry.at is the server event time, effectiveFrom defaults to it', async () => {
    await fireRates(wrap(RATES), wrap({ ...RATES, baseRate: 11000, lastChange: { by: 'a@x.com', reason: 'Offer', at: Date.UTC(2099, 0, 1) } }))
    expect(rows()[0]).toMatchObject({ reason: 'Offer', at, effectiveFrom: at })
  })
  it('a backdated effectiveFrom is kept as given', async () => {
    const back = Date.UTC(2026, 0, 1)
    await fireRates(wrap(RATES), wrap({ ...RATES, baseRate: 11000, lastChange: { by: 'a@x.com', reason: 'Correction', at: 9, effectiveFrom: back } }))
    expect(rows()[0]).toMatchObject({ effectiveFrom: back, at })
  })
  it('an invalid or non-numeric effectiveFrom (word, ISO string) falls back to the save time but keeps the reason', async () => {
    let n = 0
    for (const effectiveFrom of ['soon', '2027-01-01', '2027-01-01T00:00:00Z', null]) {
      fake.docs.clear()
      await fireRates(wrap(RATES), wrap({ ...RATES, baseRate: 11000, lastChange: { by: 'a@x.com', reason: 'Offer', at: 10 + n++, effectiveFrom } }))
      expect(rows()[0], String(effectiveFrom)).toMatchObject({ effectiveFrom: at, reason: 'Offer' })
    }
  })
  it('by in mixed case and padded is stored normalized like other actor emails (trimmed, lower case)', async () => {
    await fireRates(wrap(RATES), wrap({ ...RATES, baseRate: 11000, lastChange: { by: '  Admin@X.COM ', reason: 'Offer', at: 9 } }))
    expect(rows()[0].by).toBe('admin@x.com')
  })
})

describe('price history triggers: events', () => {
  it('rates: an all-junk doc on one side, a missing doc, {} and { doc: {} } write nothing', async () => {
    await fireRates(wrap('junk'), wrap({ ...RATES, baseRate: 11000 }))
    await fireRates(wrap({ ...RATES, baseRate: 11000 }), wrap({ baseRate: 'x', far: 'nope' }))
    await fireRates(undefined, wrap(RATES))
    await fireRates({}, wrap(RATES))
    await fireRates({ doc: {} }, wrap(RATES))
    await fireRates(wrap(RATES), {})
    expect(rows()).toHaveLength(0)
  })
  it('units: a retry of the same event id writes nothing twice; a new event id records again', async () => {
    const before = { plotArea: 1500 }, after = { plotArea: 1600, updatedBy: 'a@x.com' }
    await fireUnit(before, after, 'U-E1')
    await fireUnit(before, after, 'U-E1')
    expect(rows()).toHaveLength(1)
    await fireUnit(before, after, 'U-E2')
    expect(rows()).toHaveLength(2)
  })
  it('a retry after a transient failure part-way completes the set with no duplicates', async () => {
    const after = wrap({ ...RATES, baseRate: 1, legal: 2, clubhouse: 3 })
    fake.state.failAt = 2
    await expect(fireRates(wrap(RATES), after, 'R1')).rejects.toThrow('UNAVAILABLE')
    expect(rows()).toHaveLength(1)
    await fireRates(wrap(RATES), after, 'R1')
    expect(rows().map(row => row.path).sort()).toEqual(['price_history/R1-0', 'price_history/R1-1', 'price_history/R1-2'])
  })
  it('two concurrent deliveries of the same event record each figure once', async () => {
    const after = wrap({ ...RATES, baseRate: 1, legal: 2 })
    await Promise.all([fireRates(wrap(RATES), after, 'R2'), fireRates(wrap(RATES), after, 'R2')])
    expect(rows()).toHaveLength(2)
  })
  it('units: a delete event and a create event write nothing', async () => {
    await fireUnit({ plotArea: 1500, baseRateOverride: { basis: 'sqft', value: 1 } }, undefined)
    await fireUnit(undefined, { plotArea: 1500, baseRateOverride: { basis: 'sqft', value: 1 }, pricingReason: 'New', updatedBy: 'a@x.com' })
    expect(rows()).toHaveLength(0)
  })
  it('more than 500 changed figures in one save (above the 500-write batch limit) are all recorded once, with unique ids', async () => {
    const far = Array.from({ length: 500 }, (_, index) => ({ dimension: `D${index}`, facing: 'East', bua: 1000 + index }))
    const plc = Array.from({ length: 500 }, (_, index) => ({ type: `T${index}`, rate: index }))
    const before = { ...RATES, far, plc, premiums: undefined }
    const after = { ...before, baseRate: 11000, far: far.map(row => ({ ...row, bua: row.bua + 1 })), plc: plc.map(row => ({ ...row, rate: row.rate + 1 })) }
    expect(sanitizeRates(before)).not.toBeNull()
    expect(sanitizeRates(after)).not.toBeNull()
    await fireRates(wrap(before), wrap(after), 'BIG')
    const paths = rows().map(row => row.path)
    expect(paths).toHaveLength(1001)
    expect(new Set(paths).size).toBe(1001)
    await fireRates(wrap(before), wrap(after), 'BIG')
    expect(rows()).toHaveLength(1001)
  }, 30000)
})

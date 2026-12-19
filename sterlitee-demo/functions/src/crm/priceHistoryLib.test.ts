import { describe, expect, it } from 'vitest'
import { diffRates, diffUnit, priceOnDate, toEntries, type PriceHistoryEntry } from './priceHistoryLib'
import type { Rates } from './pricingLib'
import { sanitizeRates } from './ratesLib'

const RATES: Rates = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150, gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000,
  maintenanceRate: 4, maintenanceMonths: 24, corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [{ dimension: '30 X 50', facing: 'East', bua: 3000 }], sizes: [], plc: [{ type: 'East', rate: 500 }],
  premiums: [{ id: 'corner', label: 'Corner', basis: 'fixed', amount: 100, taxable: false }],
}

describe('diffRates', () => {
  it('lists each changed figure with old and new value', () => {
    expect(diffRates(RATES, { ...RATES, baseRate: 11000, legal: 60000 })).toEqual([{ field: 'baseRate', from: 10000, to: 11000 }, { field: 'legal', from: 50000, to: 60000 }])
  })
  it('tracks table rows by name: changed, added and removed', () => {
    const after: Rates = { ...RATES, plc: [{ type: 'Corner', rate: 900 }], far: [{ dimension: '30 X 50', facing: 'East', bua: 3100 }] }
    expect(diffRates(RATES, after)).toEqual(expect.arrayContaining([
      { field: 'plc:east', from: 500, to: null }, { field: 'plc:corner', from: null, to: 900 }, { field: 'far:30 X 50 East', from: 3000, to: 3100 },
    ]))
  })
  it('tracks premium and charge lines as a whole', () => {
    const after: Rates = { ...RATES, premiums: [{ id: 'corner', label: 'Corner', basis: 'fixed', amount: 150, taxable: false }], charges: [{ id: 'p', label: 'P', basis: 'fixed', amount: 5, taxable: true, gstRate: 0.12 }] }
    expect(diffRates(RATES, after)).toEqual([
      { field: 'premium:corner', from: { amount: 100, basis: 'fixed', taxable: false }, to: { amount: 150, basis: 'fixed', taxable: false } },
      { field: 'charge:p', from: null, to: { amount: 5, basis: 'fixed', taxable: true, gstRate: 0.12 } },
    ])
  })
  it('wording, schedule and a first or invalid save are not price history', () => {
    expect(diffRates(RATES, { ...RATES, labels: { plc: 'x' }, terms: ['a'] })).toEqual([])
    expect(diffRates(null, RATES)).toEqual([])
    expect(diffRates(RATES, null)).toEqual([])
  })
})

describe('diffUnit', () => {
  it('reports pricing fields only', () => {
    expect(diffUnit({ plotArea: 1500, plc: 'East', status: 'Available' }, { plotArea: 1600, plc: 'East', status: 'Booked', note: 'x' })).toEqual([{ field: 'plotArea', from: 1500, to: 1600 }])
  })
  it('overrides, type and picks; picks in another order are not a change; empty equals missing', () => {
    const changes = diffUnit({ premiumIds: ['a', 'b'], buaOverride: 0 }, { premiumIds: ['b', 'a'], buaOverride: undefined, baseRateOverride: { basis: 'sqft', value: 12000 }, villaTypeId: 'v3', chargeIds: [] })
    expect(changes).toEqual([{ field: 'villaTypeId', from: null, to: 'v3' }, { field: 'baseRateOverride', from: null, to: { basis: 'sqft', value: 12000 } }])
  })
  it('a removed override shows as null', () => {
    expect(diffUnit({ baseRateOverride: { basis: 'fixed', value: 5 } }, {})).toEqual([{ field: 'baseRateOverride', from: { basis: 'fixed', value: 5 }, to: null }])
  })
  it('a created or deleted villa is not history', () => {
    expect(diffUnit(undefined, { plotArea: 1 })).toEqual([])
    expect(diffUnit({ plotArea: 1 }, undefined)).toEqual([])
  })
})

describe('toEntries and priceOnDate', () => {
  const at = (day: number) => Date.UTC(2026, 11, day)
  const entries: PriceHistoryEntry[] = [
    ...toEntries([{ field: 'baseRate', from: 10000, to: 11000 }], { scope: 'project', subjectId: 'rates', by: 'a@x.com', reason: 'Q1', at: at(5), effectiveFrom: at(10) }),
    ...toEntries([{ field: 'baseRate', from: 11000, to: 12000 }], { scope: 'project', subjectId: 'rates', by: 'a@x.com', reason: 'Q2', at: at(15) }),
    ...toEntries([{ field: 'baseRate', from: 1, to: 2 }], { scope: 'villa', subjectId: 'U1', by: '', reason: '', at: at(1) }),
  ]
  it('defaults the effective date to when the change was saved', () => {
    expect(entries[1]).toMatchObject({ effectiveFrom: at(15), scope: 'project', by: 'a@x.com', reason: 'Q2' })
  })
  it('answers with the value in force on a date', () => {
    expect(priceOnDate(entries, 'rates', 'baseRate', at(2))).toBe(10000)
    expect(priceOnDate(entries, 'rates', 'baseRate', at(7))).toBe(10000)
    expect(priceOnDate(entries, 'rates', 'baseRate', at(10))).toBe(11000)
    expect(priceOnDate(entries, 'rates', 'baseRate', at(20))).toBe(12000)
  })
  it('is undefined for a subject or field with no history', () => {
    expect(priceOnDate(entries, 'rates', 'legal', at(20))).toBeUndefined()
    expect(priceOnDate(entries, 'U9', 'baseRate', at(20))).toBeUndefined()
  })
  it('keeps each subject apart', () => {
    expect(priceOnDate(entries, 'U1', 'baseRate', at(3))).toBe(2)
  })
})

describe('rates.lastChange', () => {
  const raw = { ...RATES }
  it('survives sanitizing, clipped', () => {
    expect(sanitizeRates({ ...raw, lastChange: { by: 'a@x.com', reason: 'r'.repeat(400), at: 5, effectiveFrom: 9 } })?.lastChange).toEqual({ by: 'a@x.com', reason: 'r'.repeat(300), at: 5, effectiveFrom: 9 })
  })
  it('bad or empty is dropped without voiding the rates', () => {
    for (const lastChange of ['x', { by: '', reason: '', at: 1 }, { by: 'a', reason: 'b', at: 'now' }]) expect(sanitizeRates({ ...raw, lastChange })).toEqual(RATES)
  })
})

import { describe, expect, it } from 'vitest'
import { priceVilla, type Rates } from './pricing'
import { unitPricingInput, type UnitPricingSource } from './unitPricing'

const RATES: Rates = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150, gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000,
  maintenanceRate: 4, maintenanceMonths: 24, corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [{ dimension: '30 X 50', facing: 'East', bua: 3000 }],
  sizes: [{ dimension: '30 X 50', plotArea: 1500 }],
  plc: [],
  premiums: [{ id: 'all', label: 'All', basis: 'fixed', amount: 1000, taxable: false, appliesToAll: true }, { id: 'corner', label: 'Corner', basis: 'fixed', amount: 5000, taxable: false }],
}
const unit = (extra: Partial<UnitPricingSource> = {}): UnitPricingSource => ({ plotArea: 1500, facing: 'East', ...extra })

describe('unitPricingInput (C0.1)', () => {
  it('a unit with only the required fields maps to no override, id or typeDefaults keys', () => {
    const input = unitPricingInput(unit())
    for (const key of ['baseRateOverride', 'constructionRateOverride', 'premiumIds', 'chargeIds', 'typeDefaults']) expect(key in input).toBe(false)
    expect(input).toMatchObject({ plotArea: 1500, facing: 'East' })
    expect(priceVilla(input, RATES)?.baseSalePrice).toBe(30000000)
  })
  it('does not leak other unit fields into the pricing input', () => {
    const input = unitPricingInput({ ...unit(), status: 'Sold', price: 1, villaTypeId: 't1' } as UnitPricingSource)
    expect(input).not.toHaveProperty('status')
    expect(input).not.toHaveProperty('price')
    expect(input).not.toHaveProperty('villaTypeId')
  })
  it('null overrides are treated as absent', () => {
    const input = unitPricingInput(unit({ baseRateOverride: null as never, constructionRateOverride: null as never, premiumIds: null as never }))
    expect('baseRateOverride' in input || 'constructionRateOverride' in input || 'premiumIds' in input).toBe(false)
  })
  it('carries typeDefaults only when given, and the villa override still wins', () => {
    expect('typeDefaults' in unitPricingInput(unit(), undefined)).toBe(false)
    const input = unitPricingInput(unit({ baseRateOverride: { basis: 'sqft', value: 9000 }, buaOverride: 2500 }), { baseRate: 11000, buaOverride: 2800 })
    expect(input.typeDefaults).toEqual({ baseRate: 11000, buaOverride: 2800 })
    expect(priceVilla(input, RATES)).toMatchObject({ bua: 2500, baseSalePrice: 22500000 })
  })
  it('the type default applies when the unit has no override', () => {
    expect(priceVilla(unitPricingInput(unit(), { baseRate: 11000, buaOverride: 2800 }), RATES)).toMatchObject({ bua: 2800, baseSalePrice: 30800000 })
  })
  it('premiumIds that are not an array price without crashing and pick only appliesToAll lines', () => {
    for (const bad of ['corner', { 0: 'corner' }, 7]) {
      const sheet = priceVilla(unitPricingInput(unit({ premiumIds: bad as never })), RATES)
      expect(sheet?.premiums?.map(line => line.id)).toEqual(['all'])
    }
  })
  it('an empty premiumIds array is kept and picks only appliesToAll lines', () => {
    const input = unitPricingInput(unit({ premiumIds: [] }))
    expect(input.premiumIds).toEqual([])
    expect(priceVilla(input, RATES)?.premiums?.map(line => line.id)).toEqual(['all'])
  })
  it('picked premium ids flow through to the sheet', () => {
    expect(priceVilla(unitPricingInput(unit({ premiumIds: ['corner'] })), RATES)?.premiums?.map(line => line.id)).toEqual(['all', 'corner'])
  })
  it('does not mutate the unit or the type defaults', () => {
    const source = unit({ premiumIds: ['corner'], baseRateOverride: { basis: 'fixed', value: 1 } })
    const defaults = { baseRate: 11000 }
    const copy = structuredClone(source)
    priceVilla(unitPricingInput(source, defaults), RATES)
    expect(source).toEqual(copy)
    expect(defaults).toEqual({ baseRate: 11000 })
  })
})

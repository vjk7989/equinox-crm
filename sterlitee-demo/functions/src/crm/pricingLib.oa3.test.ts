import { describe, expect, it } from 'vitest'
import { DEFAULT_SCHEDULE } from './paymentLib'
import { excelRound, excelTrunc, priceVilla, type PricingInput, type Rates } from './pricingLib'
import { sanitizeRates } from './ratesLib'
import { unitPricingInput } from '../../../src/crm/unitPricing'

const RATES: Rates = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150, gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000,
  maintenanceRate: 4, maintenanceMonths: 24, corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [{ dimension: '30 X 50', facing: 'East', bua: 3000.555 }],
  sizes: [{ dimension: '30 X 50', plotArea: 1500 }],
  plc: [{ type: 'East Facing', rate: 500 }],
}
const raw = (extra: Record<string, unknown> = {}) => ({ ...RATES, ...extra })
const villa = (extra: Partial<PricingInput> = {}): PricingInput => ({ plotArea: 1500, facing: 'East', ...extra })
const sheetOf = (extra: Partial<PricingInput> = {}, rates: Rates = RATES) => priceVilla(villa(extra), rates)!

// The pre-change formulas, written out independently of the engine.
function reference(plotArea: number, bua: number, plcRate: number) {
  const base = excelRound(bua * 10000), plc = excelRound(plotArea * plcRate)
  const infra = excelRound(plotArea * 400), bescom = excelRound(bua * 150)
  const additional = 300000 + infra + bescom
  const construction = excelRound(bua * 4000)
  const gstC = excelRound(construction * 0.05), gstA = excelRound(additional * 0.18)
  const maintenanceTotal = excelRound(bua * 4 * 24 * 1.18 + bua * 40)
  const total = base + plc + additional
  return { base, plc, additional, construction, gstC, gstA, total, maintenanceTotal, grand: total + gstC + gstA + 50000 + maintenanceTotal }
}

describe('no new keys: output equals the original engine', () => {
  it.each([[1500, 'East', 'East Facing'], [1492, 'East', ''], [1800, 'West', 'East Facing']])('plot %s %s', (plotArea, facing, plc) => {
    const result = sheetOf({ plotArea, facing, plc })
    const bua = facing === 'East' && plotArea === 1500 ? excelTrunc(3000.555, 2) : excelRound(plotArea * 2, 2)
    const expected = reference(plotArea, bua, plc ? 500 : 0)
    expect(result).toMatchObject({ bua, baseSalePrice: expected.base, plc: expected.plc, villaPricing: expected.base + expected.plc, additional: expected.additional, constructionCost: expected.construction, gstConstruction: expected.gstC, gstAdditional: expected.gstA, totalVillaCost: expected.total, maintenanceTotal: expected.maintenanceTotal, grandTotal: expected.grand })
    expect(Object.keys(result)).not.toContain('premiums')
    expect(Object.keys(result)).not.toContain('charges')
    expect(result.schedule.reduce((sum, row) => sum + (row.memo ? 0 : row.amount ?? 0), 0)).toBe(expected.grand)
  })
  it('keeps the original labels and schedule text', () => {
    const result = sheetOf({ plc: 'East Facing' })
    expect(result.plcLabel).toBe('Preferred Location Charges (PLC) – East Facing')
    expect(result.schedule.slice(0, 4).map(row => [row.particulars, row.percentage, row.timeline])).toEqual([
      ['Booking Advance (will be shifted into ATB account)', 'Booking Amount', '0 days'],
      ['On Registered ATS (incl. Legal Charges)', `${DEFAULT_SCHEDULE.atsLandPercent}%`, '15 Days from Booking'],
      ['On Sale Deed Registration', `${100 - DEFAULT_SCHEDULE.atsLandPercent}%`, '30 Days from ATS'],
      ['ATB - AGREEMENT TO BUILD COMMENCES', '', ''],
    ])
    expect(result.schedule.at(-1)).toMatchObject({ particulars: 'Before Possession', percentage: 'Additional Charges', timeline: 'Before Possession' })
  })
  it('sanitizeRates without the new keys returns exactly the old shape', () => {
    expect(sanitizeRates(raw())).toEqual(RATES)
  })
})

describe('precedence: villa override, then villa type, then rate card', () => {
  const type = { buaOverride: 3200, baseRate: 11000, constructionRate: 4500 }
  it('type default beats the rate card', () => {
    const result = sheetOf({ typeDefaults: type })
    expect(result).toMatchObject({ bua: 3200, basis: 'Villa type', baseSalePrice: 35200000, constructionCost: 14400000 })
  })
  it('villa override beats the type default', () => {
    const result = sheetOf({ typeDefaults: type, buaOverride: 3300, baseRateOverride: { basis: 'sqft', value: 12000 }, constructionRateOverride: { basis: 'fixed', value: 9000000 } })
    expect(result).toMatchObject({ bua: 3300, basis: 'Override', baseSalePrice: 39600000, constructionCost: 9000000 })
  })
  it('a malformed override falls through to the next level', () => {
    const bad = { basis: 'weird', value: 5 } as never
    expect(sheetOf({ typeDefaults: type, baseRateOverride: bad }).baseSalePrice).toBe(35200000)
    expect(sheetOf({ baseRateOverride: { basis: 'sqft', value: -1 } }).baseSalePrice).toBe(sheetOf().baseSalePrice)
  })
  it('type dimension feeds the FAR lookup', () => {
    expect(sheetOf({ plotArea: 1492, typeDefaults: { dimension: '30 X 50' } })).toMatchObject({ dimension: '30 X 50', basis: 'FAR break-up' })
  })
})

describe('premiums and charges', () => {
  const rates: Rates = {
    ...RATES,
    premiums: [
      { id: 'corner', label: 'Corner premium', basis: 'plot-sqft', amount: 100, taxable: false },
      { id: 'park', label: 'Park facing', basis: 'fixed', amount: 100000, taxable: true, appliesToAll: true },
    ],
    charges: [
      { id: 'power', label: 'Power backup', basis: 'bua-sqft', amount: 50, taxable: true, gstRate: 0.12 },
      { id: 'khata', label: 'Khata', basis: 'fixed', amount: 20000, taxable: true },
      { id: 'tree', label: 'Tree', basis: 'fixed', amount: 5000, taxable: false },
    ],
  }
  it('adds picked premiums into A and charges into B with their own GST', () => {
    const base = sheetOf()
    const result = sheetOf({ premiumIds: ['corner'], chargeIds: ['power', 'khata', 'tree', 'missing'] }, rates)
    const power = excelRound(base.bua * 50)
    expect(result.premiums).toEqual([
      { id: 'corner', label: 'Corner premium', amount: 150000, gst: 0 },
      { id: 'park', label: 'Park facing', amount: 100000, gst: 18000 },
    ])
    expect(result.charges?.map(line => [line.id, line.amount, line.gst])).toEqual([['power', power, excelRound(power * 0.12)], ['khata', 20000, 3600], ['tree', 5000, 0]])
    expect(result.villaPricing).toBe(base.villaPricing + 250000)
    expect(result.additional).toBe(base.additional + power + 25000)
    expect(result.gstPremiums).toBe(18000)
    expect(result.gstAdditional).toBe(base.gstAdditional + excelRound(power * 0.12) + 3600)
    expect(result.grandTotal).toBe(result.totalVillaCost + result.gstLegalTotal + result.maintenanceTotal)
    expect(result.schedule.reduce((sum, row) => sum + (row.memo ? 0 : row.amount ?? 0), 0)).toBe(result.grandTotal)
  })
  it('only appliesToAll lines price when no ids are picked', () => {
    expect(sheetOf({}, rates).premiums?.map(line => line.id)).toEqual(['park'])
    expect(sheetOf({}, rates).charges).toBeUndefined()
  })
})

describe('labels, fixed rows and template', () => {
  it('labels.plc replaces the PLC label', () => {
    const rates = sanitizeRates(raw({ labels: { plc: 'Location premium' } }))!
    expect(priceVilla(villa({ plc: 'East Facing' }), rates)!.plcLabel).toBe('Location premium – East Facing')
  })
  it('schedule.fixedRows replaces the fixed row text and keeps the amounts', () => {
    const base = sheetOf()
    const rates = sanitizeRates(raw({ schedule: { ...DEFAULT_SCHEDULE, fixedRows: { booking: { particulars: 'Token' }, beforePossession: { timeline: 'At handover' } } } }))!
    const result = priceVilla(villa(), rates)!
    expect(result.schedule[0]).toMatchObject({ particulars: 'Token', percentage: 'Booking Amount', timeline: '0 days' })
    expect(result.schedule.at(-1)).toMatchObject({ particulars: 'Before Possession', timeline: 'At handover' })
    expect(result.schedule.map(row => row.amount)).toEqual(base.schedule.map(row => row.amount))
  })
})

describe('sanitizeRates drops a bad optional part, never the rates', () => {
  it('keeps good parts', () => {
    const rates = sanitizeRates(raw({
      premiums: [{ id: 'a', label: ' Corner ', basis: 'fixed', amount: 10, taxable: true, gstRate: 0.12 }],
      charges: [{ id: 'b', label: 'Khata', basis: 'bua-sqft', amount: 2, taxable: false, appliesToAll: true }],
      labels: { plc: 'Loc', nope: 'x', grandTotal: '  ' },
      costSheetTemplate: { title: 'Quote', footer: 'Thanks', validityDays: 15 },
    }))!
    expect(rates.premiums).toEqual([{ id: 'a', label: 'Corner', basis: 'fixed', amount: 10, taxable: true, gstRate: 0.12 }])
    expect(rates.charges).toEqual([{ id: 'b', label: 'Khata', basis: 'bua-sqft', amount: 2, taxable: false, appliesToAll: true }])
    expect(rates.labels).toEqual({ plc: 'Loc' })
    expect(rates.costSheetTemplate).toEqual({ title: 'Quote', footer: 'Thanks', validityDays: 15 })
  })
  it.each([
    ['premiums', [{ id: 'a', label: 'x', basis: 'fixed', amount: -1, taxable: true }]],
    ['premiums', [{ id: 'a', label: 'x', basis: 'per-room', amount: 1, taxable: true }]],
    ['premiums', [{ id: 'a', label: 'x', basis: 'fixed', amount: 1 }]],
    ['premiums', 'junk'],
    ['charges', [{ id: 'a', label: 'x', basis: 'fixed', amount: 1, taxable: true, gstRate: 1.5 }]],
    ['charges', [{ id: 'a', label: 'x', basis: 'fixed', amount: 1, taxable: true }, { id: 'a', label: 'y', basis: 'fixed', amount: 1, taxable: true }]],
    ['labels', ['plc']],
    ['costSheetTemplate', 'x'],
    ['costSheetTemplate', { validityDays: -3 }],
  ])('bad %s is dropped: %j', (key, value) => {
    expect(sanitizeRates(raw({ [key]: value }))).toEqual(RATES)
  })
  it('a bad fixedRows entry is dropped but the schedule survives', () => {
    const rates = sanitizeRates(raw({ schedule: { ...DEFAULT_SCHEDULE, fixedRows: { booking: 'x', ats: { particulars: 5 }, atb: { particulars: 'Start' }, bogus: { particulars: 'y' } } } }))!
    expect(rates.schedule?.fixedRows).toEqual({ atb: { particulars: 'Start' } })
    expect(rates.schedule?.construction).toEqual(DEFAULT_SCHEDULE.construction)
  })
})

describe('unitPricingInput', () => {
  it('maps a plain unit as before and carries the new fields only when set', () => {
    const unit = { plotArea: 1500, facing: 'East', buaOverride: 0 }
    expect(unitPricingInput(unit)).toEqual({ plotArea: 1500, facing: 'East', buaOverride: 0 })
    expect(Object.keys(unitPricingInput(unit))).not.toContain('typeDefaults')
    const full = unitPricingInput({ ...unit, premiumIds: ['a'], baseRateOverride: { basis: 'sqft', value: 1 } }, { baseRate: 9 })
    expect(full).toMatchObject({ premiumIds: ['a'], baseRateOverride: { basis: 'sqft', value: 1 }, typeDefaults: { baseRate: 9 } })
  })
})

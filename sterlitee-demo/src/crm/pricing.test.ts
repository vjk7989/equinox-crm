import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { excelRound, excelTrunc, plotDimension, priceVilla, type PricingInput, type Rates } from './pricing'

// Made-up rates: the real price list never lives in the repo.
const RATES: Rates = {
  baseRate: 10000,
  constructionRate: 4000,
  clubhouse: 300000,
  infraRate: 400,
  bescomRate: 150,
  gstConstruction: 0.05,
  gstAdditional: 0.18,
  legal: 50000,
  maintenanceRate: 4,
  maintenanceMonths: 24,
  corpusRate: 40,
  gstMaintenance: 0.18,
  fallbackFactor: 2,
  far: [
    { dimension: '30 X 50', facing: 'East', bua: 3000.555 },
    { dimension: '30 X 50', facing: 'West', bua: 3100 },
  ],
  sizes: [
    { dimension: '30 X 50', plotArea: 1500 },
    { dimension: '35 X 50', plotArea: 1750 },
  ],
  plc: [
    { type: 'East Facing', rate: 500 },
    { type: 'Corner Site', rate: 900 },
  ],
}
const villa = (overrides: Partial<PricingInput> = {}): PricingInput => ({ plotArea: 1500, facing: 'East', ...overrides })
const sheet = (overrides: Partial<PricingInput> = {}, rates = RATES) => {
  const result = priceVilla(villa(overrides), rates)
  if (!result) throw new Error('expected a cost sheet')
  return result
}

describe('excel rounding', () => {
  it('rounds half away from zero on the decimal text', () => {
    expect(excelRound(2.5)).toBe(3)
    expect(excelRound(1.005, 2)).toBe(1.01)
    expect(excelRound(-2.5)).toBe(-3)
    expect(excelRound(0)).toBe(0)
  })
  it('truncates without rounding up', () => {
    expect(excelTrunc(3507.405, 2)).toBe(3507.4)
    expect(excelTrunc(4154.528445345, 2)).toBe(4154.52)
  })
})

describe('plotDimension', () => {
  it('prefers a typed dimension, then an exact plot-area size', () => {
    expect(plotDimension(villa({ dimension: ' 61.5 x 55 ' }), RATES)).toBe('61.5 x 55')
    expect(plotDimension(villa(), RATES)).toBe('30 X 50')
  })
  it('falls back to Combined Plots when plot1 is set, else Odd Site', () => {
    expect(plotDimension(villa({ plotArea: 1492, plot1: '51' }), RATES)).toBe('Combined Plots')
    expect(plotDimension(villa({ plotArea: 1492 }), RATES)).toBe('Odd Site')
  })
})

describe('built-up area basis', () => {
  it('uses a positive override rounded to 2 decimals', () => {
    expect(sheet({ buaOverride: 3282.456 })).toMatchObject({ bua: 3282.46, basis: 'Override' })
  })
  it('matches the FAR table case-insensitively and truncates', () => {
    expect(sheet({ facing: 'east' })).toMatchObject({ bua: 3000.55, basis: 'FAR break-up' })
  })
  it('falls back to plot area times the factor', () => {
    expect(sheet({ plotArea: 1492, plot1: '51' })).toMatchObject({ bua: 2984, basis: 'Fallback × 2.00000' })
  })
  it('has no cost sheet without a salable area', () => {
    expect(priceVilla(villa({ plotArea: 0, facing: 'North' }), RATES)).toBeNull()
  })
})

describe('PLC', () => {
  it('is zero when blank or an unknown type name', () => {
    expect(sheet()).toMatchObject({ plcRate: 0, plc: 0, plcLabel: 'Preferred Location Charges (PLC)' })
    expect(sheet({ plc: 'Moon View' })).toMatchObject({ plcRate: 0, plcLabel: 'Preferred Location Charges (PLC) – Moon View' })
  })
  it('looks a type up in the table or takes a typed rate', () => {
    expect(sheet({ plc: 'corner site' })).toMatchObject({ plcRate: 900, plc: 1350000 })
    expect(sheet({ plc: '1000' })).toMatchObject({ plcRate: 1000, plc: 1500000, plcLabel: 'Preferred Location Charges (PLC)' })
  })
})

describe('cost sheet totals', () => {
  const result = sheet({ plc: 'East Facing' })
  it('adds villa pricing and additional charges', () => {
    expect(result.villaPricing).toBe(result.baseSalePrice + result.plc)
    expect(result.additional).toBe(result.clubhouse + result.infra + result.bescom)
    expect(result.totalVillaCost).toBe(result.villaPricing + result.additional)
    expect(result.perSqft).toBe(Math.round(result.totalVillaCost / result.bua))
  })
  it('gets GST from construction cost and additional charges', () => {
    expect(result.gstConstruction).toBe(excelRound(result.constructionCost * 0.05))
    expect(result.gstAdditional).toBe(excelRound(result.additional * 0.18))
    expect(result.gstLegalTotal).toBe(result.gstConstruction + result.gstAdditional + 50000)
  })
  it('rounds the maintenance total once, not as the sum of its rows', () => {
    expect(result.maintenanceTotal).toBe(excelRound(result.bua * 4 * 24 * 1.18 + result.bua * 40))
    expect(result.grandTotal).toBe(result.totalVillaCost + result.gstLegalTotal + result.maintenanceTotal)
  })
  it('labels the maintenance period', () => {
    expect(result.maintenanceLabel).toBe('for 2 years')
    expect(sheet({}, { ...RATES, maintenanceMonths: 18 }).maintenanceLabel).toBe('for 18 months')
  })
})

describe('payment schedule', () => {
  it.each([{}, { plc: 'Corner Site' }, { plotArea: 1492, plot1: '51', buaOverride: 3282.4 }])('totals exactly the grand total (%o)', overrides => {
    const result = sheet(overrides)
    expect(result.schedule.reduce((sum, row) => sum + (row.amount ?? 0), 0)).toBe(result.grandTotal)
  })
  it('has the ATB header and no amount on the booking advance', () => {
    const { schedule } = sheet()
    expect(schedule[0].amount).toBeNull()
    expect(schedule.find(row => row.header)?.particulars).toBe('ATB - AGREEMENT TO BUILD COMMENCES')
    expect(schedule).toHaveLength(13)
  })
})

describe('terms', () => {
  it('quote the live rates', () => {
    const { terms } = sheet()
    expect(terms[1]).toContain('₹4.00 per sq. ft. per month for two (2) years')
    expect(terms).toContain('     a. East Facing: ₹500/sft')
    expect(terms[terms.length - 1]).toBe('10. To calculate Construction cost, multiply BUA x 4,000/- psf')
  })
})

// Golden figures come from the real workbook, supplied as a local JSON file that is never committed.
type Fixture = { rates: Rates; villas: { unitNo: string; input: PricingInput; cached: { bua: number; baseSalePrice: number; totalVillaCost: number } }[]; golden: Record<string, Record<string, number | (number | null)[]>> }
const fixturePath = process.env.COST_SHEET_FIXTURE

describe.skipIf(!fixturePath)('golden cost sheets (COST_SHEET_FIXTURE)', () => {
  const fixture = fixturePath ? (JSON.parse(readFileSync(fixturePath, 'utf8')) as Fixture) : null
  const priced = (unitNo: string) => {
    const entry = fixture!.villas.find(item => item.unitNo === unitNo)
    if (!entry) throw new Error(`villa ${unitNo} missing from fixture`)
    return priceVilla(entry.input, fixture!.rates)!
  }

  it('reproduces every checked figure for the sample villas', () => {
    for (const [unitNo, expected] of Object.entries(fixture!.golden)) {
      const result = priced(unitNo)
      for (const [key, value] of Object.entries(expected)) {
        if (key === 'scheduleAmounts') expect(result.schedule.map(row => row.amount), `${unitNo} schedule`).toEqual(value)
        else expect(result[key as keyof typeof result], `${unitNo} ${key}`).toBe(value)
      }
    }
  })

  it('matches the workbook cached BUA, base price and total for every villa', () => {
    for (const villa of fixture!.villas) {
      const result = priceVilla(villa.input, fixture!.rates)!
      expect({ unitNo: villa.unitNo, bua: result.bua, base: result.baseSalePrice, total: result.totalVillaCost }).toEqual({ unitNo: villa.unitNo, bua: villa.cached.bua, base: villa.cached.baseSalePrice, total: villa.cached.totalVillaCost })
    }
  })

  it('always schedules exactly the grand total', () => {
    for (const villa of fixture!.villas) {
      const result = priceVilla(villa.input, fixture!.rates)!
      expect(result.schedule.reduce((sum, row) => sum + (row.amount ?? 0), 0), villa.unitNo).toBe(result.grandTotal)
    }
  })
})

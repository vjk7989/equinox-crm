import { describe, expect, it } from 'vitest'
import { DEFAULT_SCHEDULE, DEFAULT_TERMS, percentText, renderTerms, sanitizeSchedule, sanitizeTerms, type PaymentScheduleSettings } from './paymentSchedule'
import { priceVilla, type Rates } from './pricing'
import { sanitizeRates } from './rates'

const RATES: Rates = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150, gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000,
  maintenanceRate: 4, maintenanceMonths: 24, corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [{ dimension: '30 X 50', facing: 'East', bua: 3000.555 }],
  sizes: [{ dimension: '30 X 50', plotArea: 1500 }],
  plc: [{ type: 'East Facing', rate: 500 }, { type: 'Corner Site', rate: 900 }],
}
const sheet = (rates: Rates) => priceVilla({ plotArea: 1500, facing: 'East', plc: 'East Facing' }, rates)!
const sum = (rows: { amount: number | null }[]) => rows.reduce((total, row) => total + (row.amount ?? 0), 0)
// Fixed rows before the construction part: booking advance, ATS, sale deed, ATB header.
const constructionRows = (result: ReturnType<typeof sheet>, count: number) => result.schedule.slice(4, 4 + count)

const FOUR_ROWS: PaymentScheduleSettings = {
  atsLandPercent: 20,
  construction: [
    { particulars: 'On Execution of ATB', percent: 30, timeline: '15 Days', prePossessionPercent: 0 },
    { particulars: 'On Slab', percent: 30, timeline: 'On Milestone', prePossessionPercent: 40 },
    { particulars: 'On Plastering', percent: 20, timeline: 'On Milestone', prePossessionPercent: 60 },
    { particulars: 'On Completion', percent: 20, timeline: 'Before Possession', prePossessionPercent: 0 },
  ],
}

describe('custom construction schedule', () => {
  const result = sheet({ ...RATES, schedule: FOUR_ROWS })
  const base = sheet(RATES)

  it('the four construction rows add up to construction with GST plus the pre-possession charges', () => {
    const rows = constructionRows(result, 4)
    expect(rows.map(row => row.particulars)).toEqual(['On Execution of ATB', 'On Slab', 'On Plastering', 'On Completion'])
    expect(sum(rows)).toBe(result.constructionCost + result.gstConstruction + result.maintenanceTotal)
  })

  it('the maintenance total is preserved exactly across the rows that carry it (40/60 split)', () => {
    // Same rows with every pre-possession share moved to the last row: rows 2 and 3 then carry only their construction part.
    const moved = sheet({ ...RATES, schedule: { ...FOUR_ROWS, construction: FOUR_ROWS.construction.map((item, index) => ({ ...item, prePossessionPercent: index === 3 ? 100 : 0 })) } })
    const rows = constructionRows(result, 4)
    const plain = constructionRows(moved, 4)
    const pre = [1, 2].map(index => (rows[index].amount ?? 0) - (plain[index].amount ?? 0))
    expect(pre[0] + pre[1]).toBe(result.maintenanceTotal)
    expect(pre[0]).toBe(Math.round(result.maintenanceTotal * 0.4))
    expect(rows[0].amount).toBe(plain[0].amount)
    expect(result.maintenanceTotal).toBe(base.maintenanceTotal)
  })

  it('the whole sheet still adds up to the grand total, which does not change', () => {
    expect(sum(result.schedule)).toBe(result.grandTotal)
    expect(result.grandTotal).toBe(base.grandTotal)
  })

  it('ATS and sale deed use the custom land percentage (20 / 80)', () => {
    expect(result.schedule.slice(1, 3).map(row => row.percentage)).toEqual(['20%', '80%'])
  })

  it('percentages are generated, the last row showing what remains', () => {
    expect(constructionRows(result, 4).map(row => row.percentage)).toEqual(['30%', '30% (add 40% of pre-possession charges)', '20% (add 60% of pre-possession charges)', '20%'])
  })

  it('leading rows summing to 100 leave the last row 0% with only rounding', () => {
    const schedule: PaymentScheduleSettings = { atsLandPercent: 25, construction: [
      { particulars: 'A', percent: 50, timeline: '', prePossessionPercent: 100 },
      { particulars: 'B', percent: 50, timeline: '', prePossessionPercent: 0 },
      { particulars: 'C', percent: 0, timeline: '', prePossessionPercent: 0 },
    ] }
    const custom = sheet({ ...RATES, schedule })
    expect(constructionRows(custom, 3)[2].percentage).toBe('0%')
    expect(sum(custom.schedule)).toBe(custom.grandTotal)
  })
})

describe('invalid schedules fall back to the default; rates are kept', () => {
  const row = (percent: number, pre = 0, particulars = 'Row') => ({ particulars, percent, timeline: '', prePossessionPercent: pre })
  it.each([
    ['not an object', 'x'],
    ['ATS over 100', { atsLandPercent: 101, construction: [row(50, 100), row(50)] }],
    ['ATS negative', { atsLandPercent: -1, construction: [row(50, 100), row(50)] }],
    ['one row', { atsLandPercent: 25, construction: [row(100, 100)] }],
    ['21 rows', { atsLandPercent: 25, construction: Array.from({ length: 21 }, (_, i) => row(i ? 1 : 1, i === 0 ? 100 : 0)) }],
    ['leading rows over 100', { atsLandPercent: 25, construction: [row(60, 100), row(50), row(0)] }],
    ['pre-possession 90%', { atsLandPercent: 25, construction: [row(50, 90), row(50)] }],
    ['blank particulars', { atsLandPercent: 25, construction: [row(50, 100, '  '), row(50)] }],
    ['percent not a number', { atsLandPercent: 25, construction: [{ particulars: 'A', percent: '50', timeline: '', prePossessionPercent: 100 }, row(50)] }],
  ])('%s -> null', (_name, raw) => {
    expect(sanitizeSchedule(raw)).toBeNull()
  })

  it('sanitizeRates drops only the bad schedule/terms and keeps every rate', () => {
    expect(sanitizeRates({ ...RATES, schedule: { atsLandPercent: 25, construction: [row(60, 100), row(50), row(0)] }, terms: [] })).toEqual(RATES)
  })

  it('a rates object without a schedule prices exactly like the default schedule', () => {
    expect(sheet(RATES).schedule).toEqual(sheet({ ...RATES, schedule: DEFAULT_SCHEDULE }).schedule)
  })

  it('a valid schedule survives sanitizeRates', () => {
    expect(sanitizeRates({ ...RATES, schedule: FOUR_ROWS })?.schedule).toEqual(FOUR_ROWS)
  })

  it('sanitizeTerms: 1..40 non-blank lines, each clipped to 400', () => {
    expect(sanitizeTerms(['a'])).toEqual(['a'])
    expect(sanitizeTerms(Array.from({ length: 41 }, () => 'x'))).toBeNull()
    expect(sanitizeTerms(['x'.repeat(500)])?.[0]).toHaveLength(400)
    expect(sanitizeTerms('a')).toBeNull()
    expect(sanitizeTerms(['a', 5])).toBeNull()
  })
})

// The fixed termsOf this replaced, copied from the previous pricing.ts.
const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
function oldTermsOf(rates: Rates): string[] {
  const years = rates.maintenanceMonths / 12
  const period = Number.isInteger(years) ? `${NUMBER_WORDS[years] ?? years} (${years}) ${years === 1 ? 'year' : 'years'}` : `${rates.maintenanceMonths} months`
  return [
    '1. Applicable GST must be paid along with each installment.',
    `2. Advance Maintenance Charges of ₹${rates.maintenanceRate.toFixed(2)} per sq. ft. per month for ${period}, calculated on the saleable area, must be paid 15 days prior to the possession date, along with applicable GST.`,
    '3. E-Stamping charges of 0.5% of the sale consideration value shall be applicable at the time of execution of the ATS.',
    '4. Sale Deed registration charges are payable as per actuals.',
    '5. TDS at 1% of the total land cost shall be deducted and paid directly to the Government through the online process using the builder’s PAN.',
    '6. GST, Stamp Duty, and other statutory charges are subject to change from time to time as per Government norms, without prior notice.',
    '7. PLC (Preferred Location Charges) – Applicable as follows:',
    ...rates.plc.map((item, index) => `     ${String.fromCharCode(97 + index)}. ${item.type}: ₹${item.rate}/sft`),
    '8. Legal charges are payable at the time of ATS execution.',
    '9. Maintenance and Corpus Fund must be paid before villa possession.',
    `10. To calculate Construction cost, multiply BUA x ${rates.constructionRate.toLocaleString('en-US')}/- psf`,
  ]
}

describe('renderTerms(DEFAULT_TERMS) == the old termsOf', () => {
  it.each([
    ['24 months, two PLCs', RATES],
    ['18 months, one PLC, 4,500 rate', { ...RATES, maintenanceMonths: 18, plc: [{ type: 'Only', rate: 700 }], constructionRate: 4500 }],
    ['12 months (singular year)', { ...RATES, maintenanceMonths: 12 }],
    ['36 months, no PLC', { ...RATES, maintenanceMonths: 36, plc: [] }],
    ['132 months (11 years, beyond the word list)', { ...RATES, maintenanceMonths: 132 }],
    ['fractional rates', { ...RATES, maintenanceRate: 3.456, constructionRate: 12345.5 }],
  ])('%s', (_name, rates) => {
    expect(renderTerms(DEFAULT_TERMS, rates as Rates)).toEqual(oldTermsOf(rates as Rates))
    expect(sheet(rates as Rates).terms).toEqual(oldTermsOf(rates as Rates))
  })

  it('custom lines render every token, repeated tokens too', () => {
    expect(renderTerms(['{maintenanceRate}/{maintenanceRate} for {maintenancePeriod}; {constructionRate}'], RATES)).toEqual(['4.00/4.00 for two (2) years; 4,000'])
  })

  it('{plcList} only expands when it is the whole line', () => {
    expect(renderTerms(['See {plcList}'], RATES)).toEqual(['See {plcList}'])
    expect(renderTerms(['{plcList}'], { ...RATES, plc: [] })).toEqual([])
  })

  it('percentText', () => {
    expect(percentText({ prePossessionPercent: 0 }, 15)).toBe('15%')
    expect(percentText({ prePossessionPercent: 50 }, 10)).toBe('10% (add 50% of pre-possession charges)')
  })
})

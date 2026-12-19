import { describe, expect, it } from 'vitest'
import { priceVilla, type Rates } from './pricing'

// Characterisation of the payment schedule and terms under made-up rates; the configurable schedule must keep these exact outputs.
const RATES: Rates = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150, gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000,
  maintenanceRate: 4, maintenanceMonths: 24, corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [{ dimension: '30 X 50', facing: 'East', bua: 3000.555 }],
  sizes: [{ dimension: '30 X 50', plotArea: 1500 }],
  plc: [{ type: 'East Facing', rate: 500 }, { type: 'Corner Site', rate: 900 }],
}
const sheet = (rates: Rates = RATES) => priceVilla({ plotArea: 1500, facing: 'East', plc: 'East Facing' }, rates)!

describe('payment schedule (frozen)', () => {
  it('rows, percentages, timelines and amounts', () => {
    expect(sheet().schedule.map(row => [row.particulars, row.percentage, row.timeline, row.amount, row.header ?? false])).toMatchInlineSnapshot(`
      [
        [
          "Booking Advance (will be shifted into ATB account)",
          "Booking Amount",
          "0 days",
          null,
          false,
        ],
        [
          "On Registered ATS (incl. Legal Charges)",
          "25%",
          "15 Days from Booking",
          4738325,
          false,
        ],
        [
          "On Sale Deed Registration",
          "75%",
          "30 Days from ATS",
          14064975,
          false,
        ],
        [
          "ATB - AGREEMENT TO BUILD COMMENCES",
          "",
          "",
          null,
          true,
        ],
        [
          "On Execution of ATB",
          "15%",
          "15 Days from Booking",
          1890347,
          false,
        ],
        [
          "On Completion of Plinth Beam",
          "15%",
          "On Milestone completion",
          1890347,
          false,
        ],
        [
          "On Completion of 1st Floor Slab",
          "20%",
          "On Milestone completion",
          2520462,
          false,
        ],
        [
          "On Completion of 2nd Floor Slab",
          "20%",
          "On Milestone completion",
          2520462,
          false,
        ],
        [
          "On Completion of Brickwork",
          "10%",
          "On Milestone completion",
          1260231,
          false,
        ],
        [
          "On Completion of Plastering",
          "10% (add 50% of pre-possession charges)",
          "On Milestone completion",
          1490193,
          false,
        ],
        [
          "On Completion of Flooring",
          "5% (add 50% of pre-possession charges)",
          "On Milestone completion",
          860078,
          false,
        ],
        [
          "On Completion (Before Possession)",
          "5%",
          "Before Possession",
          630114,
          false,
        ],
        [
          "Before Possession",
          "Additional Charges",
          "Before Possession",
          1593098,
          false,
        ],
      ]
    `)
  })
  it('adds up to the grand total', () => {
    const result = sheet()
    expect(result.schedule.reduce((sum, row) => sum + (row.amount ?? 0), 0)).toBe(result.grandTotal)
  })
  it('a different maintenance period moves the pre-possession split, still adding up', () => {
    const result = sheet({ ...RATES, maintenanceMonths: 18 })
    expect(result.schedule.reduce((sum, row) => sum + (row.amount ?? 0), 0)).toBe(result.grandTotal)
    expect(result.maintenanceLabel).toBe('for 18 months')
  })
})

describe('terms (frozen)', () => {
  it('default terms text', () => {
    expect(sheet().terms).toMatchInlineSnapshot(`
      [
        "1. Applicable GST must be paid along with each installment.",
        "2. Advance Maintenance Charges of ₹4.00 per sq. ft. per month for two (2) years, calculated on the saleable area, must be paid 15 days prior to the possession date, along with applicable GST.",
        "3. E-Stamping charges of 0.5% of the sale consideration value shall be applicable at the time of execution of the ATS.",
        "4. Sale Deed registration charges are payable as per actuals.",
        "5. TDS at 1% of the total land cost shall be deducted and paid directly to the Government through the online process using the builder’s PAN.",
        "6. GST, Stamp Duty, and other statutory charges are subject to change from time to time as per Government norms, without prior notice.",
        "7. PLC (Preferred Location Charges) – Applicable as follows:",
        "     a. East Facing: ₹500/sft",
        "     b. Corner Site: ₹900/sft",
        "8. Legal charges are payable at the time of ATS execution.",
        "9. Maintenance and Corpus Fund must be paid before villa possession.",
        "10. To calculate Construction cost, multiply BUA x 4,000/- psf",
      ]
    `)
  })
  it('odd maintenance period and one PLC', () => {
    expect(sheet({ ...RATES, maintenanceMonths: 18, plc: [{ type: 'Only', rate: 700 }], constructionRate: 4500 }).terms).toMatchInlineSnapshot(`
      [
        "1. Applicable GST must be paid along with each installment.",
        "2. Advance Maintenance Charges of ₹4.00 per sq. ft. per month for 18 months, calculated on the saleable area, must be paid 15 days prior to the possession date, along with applicable GST.",
        "3. E-Stamping charges of 0.5% of the sale consideration value shall be applicable at the time of execution of the ATS.",
        "4. Sale Deed registration charges are payable as per actuals.",
        "5. TDS at 1% of the total land cost shall be deducted and paid directly to the Government through the online process using the builder’s PAN.",
        "6. GST, Stamp Duty, and other statutory charges are subject to change from time to time as per Government norms, without prior notice.",
        "7. PLC (Preferred Location Charges) – Applicable as follows:",
        "     a. Only: ₹700/sft",
        "8. Legal charges are payable at the time of ATS execution.",
        "9. Maintenance and Corpus Fund must be paid before villa possession.",
        "10. To calculate Construction cost, multiply BUA x 4,500/- psf",
      ]
    `)
  })
  it('a one-year period reads singular', () => {
    expect(sheet({ ...RATES, maintenanceMonths: 12 }).terms[1]).toMatchInlineSnapshot(`"2. Advance Maintenance Charges of ₹4.00 per sq. ft. per month for one (1) year, calculated on the saleable area, must be paid 15 days prior to the possession date, along with applicable GST."`)
  })
})

import { renderTerms, sanitizeSchedule, sanitizeTerms, DEFAULT_SCHEDULE, DEFAULT_TERMS } from './paymentSchedule'
import { sanitizeRates } from './rates'

describe('configurable schedule and terms', () => {
  it('the default settings give the same sheet as no settings', () => {
    expect(sheet({ ...RATES, schedule: DEFAULT_SCHEDULE, terms: DEFAULT_TERMS }).schedule).toEqual(sheet().schedule)
    expect(sheet({ ...RATES, schedule: DEFAULT_SCHEDULE, terms: DEFAULT_TERMS }).terms).toEqual(sheet().terms)
  })
  it('a changed schedule still adds up to the grand total and shows generated percentages', () => {
    const schedule = { atsLandPercent: 30, construction: [
      { particulars: 'On Execution of ATB', percent: 40, timeline: '15 Days', prePossessionPercent: 0 },
      { particulars: 'On Plastering', percent: 30, timeline: 'On Milestone', prePossessionPercent: 100 },
      { particulars: 'On Completion', percent: 30, timeline: 'Before Possession', prePossessionPercent: 0 },
    ] }
    const result = sheet({ ...RATES, schedule })
    expect(result.schedule.reduce((sum, row) => sum + (row.amount ?? 0), 0)).toBe(result.grandTotal)
    expect(result.schedule.map(row => row.percentage)).toEqual(['Booking Amount', '30%', '70%', '', '40%', '30% (add 100% of pre-possession charges)', '30%', 'Additional Charges'])
  })
  it('invalid schedules fall back to the original; rates are never dropped for them', () => {
    expect(sanitizeSchedule({ atsLandPercent: 25, construction: [{ particulars: 'x', percent: 50, timeline: '', prePossessionPercent: 0 }] })).toBeNull()
    expect(sanitizeSchedule({ atsLandPercent: 25, construction: [{ particulars: 'a', percent: 60, timeline: '', prePossessionPercent: 50 }, { particulars: 'b', percent: 60, timeline: '', prePossessionPercent: 50 }, { particulars: 'c', percent: 0, timeline: '', prePossessionPercent: 0 }] })).toBeNull()
    expect(sanitizeRates({ ...RATES, schedule: { nonsense: true }, terms: [''] })).toEqual(RATES)
  })
  it('terms tokens render, and an empty or blank line list is rejected', () => {
    expect(renderTerms(['Rate {maintenanceRate} / {constructionRate}', '{plcList}'], RATES)).toEqual(['Rate 4.00 / 4,000', '     a. East Facing: ₹500/sft', '     b. Corner Site: ₹900/sft'])
    expect(sanitizeTerms([])).toBeNull()
    expect(sanitizeTerms(['ok', ' '])).toBeNull()
  })
})

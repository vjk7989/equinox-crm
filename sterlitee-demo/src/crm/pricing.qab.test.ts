import { describe, expect, it } from 'vitest'
import { DEFAULT_SCHEDULE, DEFAULT_TERMS, planPayments, type PaymentScheduleSettings } from './paymentSchedule'
import { isBuaEstimated, priceVilla, type PricingInput, type Rates } from './pricing'

// QA-07 / QA-08 / QA-12 / QA-13 at the pricing-engine level. Made-up rates.
const RATES: Rates = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150,
  gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000, maintenanceRate: 5, maintenanceMonths: 24,
  corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [{ dimension: '30 X 50', facing: 'East', bua: 3000 }],
  sizes: [{ dimension: '30 X 50', plotArea: 1500 }],
  plc: [{ type: 'East Facing', rate: 500 }, { type: 'Corner Site', rate: 900 }],
}
const WARNING = 'PLC not in the PLC table — choose a type'
const price = (overrides: Partial<PricingInput> = {}, rates: Rates = RATES) => {
  const sheet = priceVilla({ plotArea: 1500, facing: 'East', ...overrides }, rates)
  if (!sheet) throw new Error('expected a cost sheet')
  return sheet
}
const withSchedule = (patch: Partial<PaymentScheduleSettings>): Rates => ({ ...RATES, schedule: { ...DEFAULT_SCHEDULE, ...patch } })
const priced = (rows: { amount: number | null; header?: boolean; memo?: boolean }[]) =>
  rows.filter(row => !row.header && !row.memo && typeof row.amount === 'number').reduce((sum, row) => sum + (row.amount as number), 0)

describe('QA-07 PLC from the PLC table', () => {
  it('known type prices at the table rate with no warning', () => {
    const sheet = price({ plc: 'East Facing' })
    expect(sheet.plcRate).toBe(500)
    expect(sheet.plc).toBe(1500 * 500)
    expect(sheet.plcWarning).toBeUndefined()
  })

  it.each([' east facing ', 'EAST FACING', 'corner site'])('type match ignores case and outer spaces: %j', plc => {
    const sheet = price({ plc })
    expect(sheet.plcRate).toBeGreaterThan(0)
    expect(sheet.plcWarning).toBeUndefined()
  })

  it.each(['300', ' 300 ', '0', '1e3', '-50', '0x10'])('raw number %j raises the warning', plc => {
    const sheet = price({ plc })
    expect(sheet.plcWarning).toBe(WARNING)
  })

  it('raw number still prices as a typed ₹/sft rate (older data)', () => {
    expect(price({ plc: '300' }).plc).toBe(1500 * 300)
  })

  it.each(['Lake View', 'East', 'East Facing Corner'])('unknown type %j prices at zero WITH a warning (never silently)', plc => {
    const sheet = price({ plc })
    expect(sheet.plcRate).toBe(0)
    expect(sheet.plc).toBe(0)
    expect(sheet.plcWarning).toBe(WARNING)
    expect(sheet.plcLabel).toContain(plc.trim())
  })

  it('empty PLC table: any type gets the warning', () => {
    const sheet = price({ plc: 'East Facing' }, { ...RATES, plc: [] })
    expect(sheet.plcRate).toBe(0)
    expect(sheet.plcWarning).toBe(WARNING)
  })

  it.each([undefined, '', '   '])('no PLC (%j) is not a warning', plc => {
    const sheet = price({ plc })
    expect(sheet.plcRate).toBe(0)
    expect(sheet.plcWarning).toBeUndefined()
  })

  it('a table type whose name is numeric is still treated as a raw number (edge)', () => {
    // Documents current behaviour: the number check runs before the table lookup.
    const sheet = price({ plc: '100' }, { ...RATES, plc: [{ type: '100', rate: 999 }] })
    expect(sheet.plcRate).toBe(100)
    expect(sheet.plcWarning).toBe(WARNING)
  })
})

describe('QA-08 BUA estimated flag', () => {
  it('fallback basis is estimated for any unit, not just placeholders', () => {
    const sheet = price({ plotArea: 1600, facing: 'West' })
    expect(sheet.basis).toMatch(/^Fallback/)
    expect(isBuaEstimated(sheet)).toBe(true)
  })

  it('FAR break-up and override are not estimated', () => {
    expect(isBuaEstimated(price())).toBe(false)
    expect(isBuaEstimated(price({ plotArea: 1600, buaOverride: 2500 }))).toBe(false)
  })

  it('override equal to the fallback value is still an override, not estimated', () => {
    const sheet = price({ plotArea: 1600, facing: 'West', buaOverride: 1600 * RATES.fallbackFactor })
    expect(sheet.basis).toBe('Override')
    expect(isBuaEstimated(sheet)).toBe(false)
  })

  it('FAR row equal to the fallback value is FAR, not estimated', () => {
    const sheet = price({}, { ...RATES, far: [{ dimension: '30 X 50', facing: 'East', bua: 1500 * RATES.fallbackFactor }] })
    expect(sheet.basis).toBe('FAR break-up')
    expect(isBuaEstimated(sheet)).toBe(false)
  })

  it.each([null, undefined])('null/undefined sheet is not estimated (%s)', value => {
    expect(isBuaEstimated(value)).toBe(false)
  })

  it('basis that merely contains "Fallback" mid-string is not estimated', () => {
    expect(isBuaEstimated({ basis: 'Override (Fallback ignored)' })).toBe(false)
  })
})

describe('QA-12 maintenance clause', () => {
  it('default term says per sq. ft. per month for the period', () => {
    const term = DEFAULT_TERMS.find(line => line.includes('{maintenanceRate}'))
    expect(term).toMatch(/per sq\. ft\. per month for \{maintenancePeriod\}/)
  })

  it('rendered terms read "per month for two (2) years" and match the charge', () => {
    const sheet = price()
    const term = sheet.terms.find(line => line.includes('Advance Maintenance'))
    expect(term).toContain('₹5.00 per sq. ft. per month for two (2) years')
    expect(sheet.maintenance).toBe(sheet.bua * 5 * 24)
  })

  it('non-whole-year period reads in months', () => {
    const term = price({}, { ...RATES, maintenanceMonths: 18 }).terms.find(line => line.includes('Advance Maintenance'))
    expect(term).toContain('per month for 18 months')
  })
})

describe('QA-11 term numbering source', () => {
  it('default terms carry their own numbers once, including two-digit ones', () => {
    for (const line of price().terms.filter(line => /^\d/.test(line))) expect(line).not.toMatch(/^\d+\.\s*\d+\./)
    expect(price().terms.some(line => line.startsWith('10.'))).toBe(true)
  })
})

describe('QA-13 booking amount memo row', () => {
  const booking = (rates: Rates) => price({}, rates).schedule[0]

  it('admin amount shows on the booking row, flagged memo', () => {
    const row = booking(withSchedule({ bookingAmount: 200000 }))
    expect(row.percentage).toBe('Booking Amount')
    expect(row.amount).toBe(200000)
    expect(row.memo).toBe(true)
  })

  it.each([0, undefined, -5, Number.NaN])('bookingAmount %s gives a null amount (shown "As agreed")', bookingAmount => {
    const row = booking(withSchedule({ bookingAmount }))
    expect(row.amount).toBeNull()
    expect(row.memo).toBe(true)
  })

  it('unsanitized string amount on rates is not passed through as text (edge)', () => {
    // priceVilla trusts rates.schedule; ratesLib sanitizes on load, so a string can only arrive if a caller skips sanitizeRates.
    const row = booking(withSchedule({ bookingAmount: '5000' as unknown as number }))
    expect(row.amount === null || typeof row.amount === 'number').toBe(true)
  })

  it('grand total and the priced schedule rows are unchanged by the booking amount', () => {
    const without = price()
    const withBooking = price({}, withSchedule({ bookingAmount: 1_000_000_000 }))
    expect(withBooking.grandTotal).toBe(without.grandTotal)
    expect(priced(withBooking.schedule)).toBe(withBooking.grandTotal)
    expect(priced(without.schedule)).toBe(without.grandTotal)
  })

  it('planPayments skips the memo row; payments sum to the grand total', () => {
    const sheet = price({}, withSchedule({ bookingAmount: 200000 }))
    const payments = planPayments({ id: 'D', value: sheet.grandTotal }, null, '2026-12-18', sheet.schedule)
    expect(payments.map(payment => payment.data.milestone)).not.toContain(sheet.schedule[0].particulars)
    expect(payments.reduce((sum, payment) => sum + (payment.data.amount as number), 0)).toBe(sheet.grandTotal)
  })

  it('planPayments with a negotiated value still excludes the memo row', () => {
    const sheet = price({}, withSchedule({ bookingAmount: 200000 }))
    const payments = planPayments({ id: 'D', value: 12_345_679 }, null, '2026-12-18', sheet.schedule)
    expect(payments.reduce((sum, payment) => sum + (payment.data.amount as number), 0)).toBe(12_345_679)
    expect(payments.every(payment => payment.data.milestone !== sheet.schedule[0].particulars)).toBe(true)
  })

  it('a memo row alone gives no cost-sheet payments (falls back to the percent split)', () => {
    const rows = [{ particulars: 'Booking', timeline: '0 days', amount: 50000, memo: true }]
    const payments = planPayments({ id: 'D', value: 1000 }, null, '2026-12-18', rows)
    expect(payments).toHaveLength(DEFAULT_SCHEDULE.construction.length)
    expect(payments.reduce((sum, payment) => sum + (payment.data.amount as number), 0)).toBe(1000)
  })
})

import { describe, expect, it } from 'vitest'
import { DEFAULT_SCHEDULE, sanitizeSchedule } from './paymentSchedule'
import { sanitizeRates } from '../../functions/src/crm/ratesLib'

// QA-13: bookingAmount is optional, ≥ 0, kept only when > 0, rounded to whole rupees.
const raw = (bookingAmount: unknown) => ({ ...DEFAULT_SCHEDULE, bookingAmount })

describe('QA-13 sanitizeSchedule bookingAmount', () => {
  it('keeps a positive amount', () => {
    expect(sanitizeSchedule(raw(200000))?.bookingAmount).toBe(200000)
  })

  it('rounds to whole rupees', () => {
    expect(sanitizeSchedule(raw(1500.6))?.bookingAmount).toBe(1501)
  })

  it.each([0, undefined])('%s is accepted and dropped from the result', value => {
    const schedule = sanitizeSchedule(raw(value))
    expect(schedule).not.toBeNull()
    expect(schedule && 'bookingAmount' in schedule).toBe(false)
  })

  it('a positive amount that rounds to 0 is not stored as bookingAmount: 0 (edge)', () => {
    const schedule = sanitizeSchedule(raw(0.4))
    expect(schedule).not.toBeNull()
    expect(schedule?.bookingAmount ?? undefined).toBeUndefined()
  })

  it.each([-1, -0.01, Number.NaN, Number.POSITIVE_INFINITY, '5000', null, true, {}])('rejects %j', value => {
    expect(sanitizeSchedule(raw(value))).toBeNull()
  })

  it('huge finite amount is kept (no upper cap)', () => {
    expect(sanitizeSchedule(raw(1e12))?.bookingAmount).toBe(1e12)
  })

  it('construction rows and pre-possession still total 100% with an amount present', () => {
    const schedule = sanitizeSchedule(raw(200000))!
    expect(schedule.construction.reduce((sum, row) => sum + row.prePossessionPercent, 0)).toBe(100)
    expect(schedule.construction).toEqual(DEFAULT_SCHEDULE.construction)
  })
})

describe('QA-13 rates load with a bad booking amount', () => {
  const RATES = {
    baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150,
    gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000, maintenanceRate: 5, maintenanceMonths: 24,
    corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
    far: [{ dimension: '30 X 50', facing: 'East', bua: 3000 }],
    sizes: [{ dimension: '30 X 50', plotArea: 1500 }],
    plc: [{ type: 'East Facing', rate: 500 }],
  }
  const custom = { atsLandPercent: 40, construction: DEFAULT_SCHEDULE.construction }

  it('valid amount survives sanitizeRates', () => {
    expect(sanitizeRates({ ...RATES, schedule: { ...custom, bookingAmount: 100000 } })?.schedule?.bookingAmount).toBe(100000)
  })

  it('an invalid amount drops the whole custom schedule back to defaults (documents current behaviour)', () => {
    const rates = sanitizeRates({ ...RATES, schedule: { ...custom, bookingAmount: -1 } })
    expect(rates).not.toBeNull()
    expect(rates?.schedule).toBeUndefined()
  })
})

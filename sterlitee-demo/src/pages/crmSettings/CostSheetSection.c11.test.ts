import { describe, expect, it } from 'vitest'
import { DEFAULT_SCHEDULE, DEFAULT_TERMS } from '../../crm/paymentSchedule'
import type { Rates } from '../../crm/pricing'
import { withEditedSchedule, type Draft } from './CostSheetSection'

const RATES: Rates = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150, gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000,
  maintenanceRate: 4, maintenanceMonths: 24, corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [], sizes: [], plc: [],
  premiums: [{ id: 'p', label: 'Corner', basis: 'fixed', amount: 1, taxable: false }],
  labels: { plc: 'Location' },
  costSheetTemplate: { title: 'Offer' },
  schedule: { ...DEFAULT_SCHEDULE, fixedRows: { ats: { particulars: 'ATS stage' } } },
}
const draft = (extra: Partial<Draft> = {}): Draft => ({ ...DEFAULT_SCHEDULE, construction: DEFAULT_SCHEDULE.construction.map(row => ({ ...row })), terms: DEFAULT_TERMS.join('\n'), ...extra })

describe('cost sheet section save keeps what it does not edit', () => {
  it('keeps the fixed rows and every other rates key', () => {
    const next = withEditedSchedule(RATES, draft({ atsLandPercent: 30 }))!
    expect(next.schedule?.atsLandPercent).toBe(30)
    expect(next.schedule?.fixedRows).toEqual({ ats: { particulars: 'ATS stage' } })
    expect(next).toMatchObject({ premiums: RATES.premiums, labels: RATES.labels, costSheetTemplate: RATES.costSheetTemplate, baseRate: 10000 })
  })
  it('replaces the terms and the booking amount it edits', () => {
    const next = withEditedSchedule(RATES, draft({ terms: 'One\nTwo', bookingAmount: 50000 }))!
    expect(next.terms).toEqual(['One', 'Two'])
    expect(next.schedule?.bookingAmount).toBe(50000)
    expect(withEditedSchedule({ ...RATES, schedule: { ...RATES.schedule!, bookingAmount: 9 } }, draft({ bookingAmount: 0 }))!.schedule?.bookingAmount).toBeUndefined()
  })
  it('refuses an invalid schedule', () => {
    expect(withEditedSchedule(RATES, draft({ terms: '' }))).toBeNull()
    expect(withEditedSchedule(RATES, draft({ atsLandPercent: 150 }))).toBeNull()
  })
})

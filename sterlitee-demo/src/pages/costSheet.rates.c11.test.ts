import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_SCHEDULE } from '../crm/paymentSchedule'
import type { Rates } from '../crm/pricing'
import { RatesPage, mergeRates } from './Rates'

const BASE: Rates = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150, gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000,
  maintenanceRate: 4, maintenanceMonths: 24, corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [], sizes: [], plc: [{ type: 'East', rate: 500 }], schedule: DEFAULT_SCHEDULE,
}

describe('mergeRates', () => {
  it('applies only the keys the page changed onto the latest stored rates', () => {
    const latest = { ...BASE, legal: 60000, labels: { plc: 'Location' } }
    const current = { ...BASE, baseRate: 11000 }
    const { merged, conflict } = mergeRates(BASE, current, latest)
    expect(merged).toMatchObject({ baseRate: 11000, legal: 60000, labels: { plc: 'Location' } })
    expect(conflict).toBe(false)
  })
  it('the page wins on a key changed in both places and reports it', () => {
    const { merged, conflict } = mergeRates(BASE, { ...BASE, baseRate: 11000 }, { ...BASE, baseRate: 12000 })
    expect(merged.baseRate).toBe(11000)
    expect(conflict).toBe(true)
  })
  it('the same change made in both places is not a conflict', () => {
    expect(mergeRates(BASE, { ...BASE, baseRate: 11000 }, { ...BASE, baseRate: 11000 }).conflict).toBe(false)
  })
  it('merges the schedule per key, so fixed rows and milestones changed apart both survive', () => {
    const milestones = { ...DEFAULT_SCHEDULE, atsLandPercent: 25 }
    const fixedRows = { ats: { particulars: 'ATS stage' } }
    const { merged, conflict } = mergeRates(BASE, { ...BASE, schedule: { ...DEFAULT_SCHEDULE, fixedRows } }, { ...BASE, schedule: milestones })
    expect(merged.schedule).toMatchObject({ atsLandPercent: 25, fixedRows })
    expect(conflict).toBe(false)
  })
  it('removes a key the page cleared, keeps one it did not touch', () => {
    const base = { ...BASE, labels: { plc: 'X' }, costSheetTemplate: { title: 'T' } }
    const { merged } = mergeRates(base, { ...base, labels: undefined } as Rates, base)
    expect('labels' in merged).toBe(false)
    expect(merged.costSheetTemplate).toEqual({ title: 'T' })
  })
  it('an unchanged page leaves the latest rates exactly as stored', () => {
    const latest = { ...BASE, legal: 1 }
    expect(mergeRates(BASE, BASE, latest).merged).toEqual(latest)
  })
})

describe('RatesPage', () => {
  it('renders without the merge note before any save', () => {
    expect(renderToStaticMarkup(createElement(RatesPage, { value: { rates: BASE }, onSave: () => undefined }))).not.toContain('updated elsewhere')
  })
})

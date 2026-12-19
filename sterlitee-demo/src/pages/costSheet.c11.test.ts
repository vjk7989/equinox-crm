import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/storage', () => ({ getDownloadURL: vi.fn(), ref: vi.fn() }))
vi.mock('../firebase', () => ({ storage: {} }))

const { DEFAULT_CRM_SETTINGS, CrmSettingsContext } = await import('../crm/crmSettings')
const { sanitizeVillaTypes } = await import('../../functions/src/crm/villaTypesLib')
const { UnitCostSheet } = await import('./UnitCostSheet')
const { RatesPage } = await import('./Rates')
type Unit = import('../data').Unit
type Rates = import('../crm/pricing').Rates

const RATES: Rates = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150,
  gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000, maintenanceRate: 5, maintenanceMonths: 24,
  corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [{ dimension: '30 X 50', facing: 'East', bua: 3000 }],
  sizes: [{ dimension: '30 X 50', plotArea: 1500 }],
  plc: [{ type: 'East Facing', rate: 500 }],
  premiums: [{ id: 'corner', label: 'Corner premium', basis: 'plot-sqft', amount: 200, taxable: true }],
  charges: [{ id: 'power', label: 'Power backup', basis: 'fixed', amount: 40000, taxable: false }],
}
const types = sanitizeVillaTypes([{ id: 'v3', label: '3BHK East', config: '3BHK', bua: 3200, carpet: 2000, specs: [], floorPlans: [], priceBasis: {}, active: true }])
const unit = (extra: Partial<Unit> = {}): Unit => ({
  id: 'U1', project: 'Palm Grove', tower: '', floor: 0, unitNo: '7', config: 'Villa', carpet: 0, sba: 0,
  facing: 'East', price: 0, rate: 0, status: 'Available', rera: '', plotArea: 1500, buaOverride: 0, ...extra,
})
const noop = () => undefined
const sheet = (target: Unit, rates: Rates | null = RATES) =>
  renderToStaticMarkup(createElement(CrmSettingsContext.Provider, { value: { ...DEFAULT_CRM_SETTINGS, villaTypes: types } },
    createElement(UnitCostSheet, { unit: target, rates, leads: [], clubCandidates: [], canChangeStatus: false, canEditPricing: true, canBook: false, onStatus: noop, onPricing: noop, onBook: noop, onClub: noop, onBack: noop })))
const text = (markup: string) => markup.replace(/<[^>]*>/g, '|').replace(/&amp;/g, '&')

describe('C1.1 cost sheet', () => {
  it('shows the unit project, not a fixed project name', () => {
    const out = text(sheet(unit()))
    expect(out).toContain('Palm Grove')
    expect(out).not.toContain('Sterlitee Regal Park')
  })
  it('lists picked premiums and charges and the premium GST apart from the additional-charges GST', () => {
    const out = text(sheet(unit({ premiumIds: ['corner'], chargeIds: ['power'] })))
    expect(out).toContain('Corner premium')
    expect(out).toContain('Power backup')
    expect(out).toContain('GST on premiums')
    expect(text(sheet(unit()))).not.toContain('GST on premiums')
  })
  it('offers premium and charge pickers, villa type and rate overrides in the editor', () => {
    const out = sheet(unit({ premiumIds: ['corner'] }))
    expect(out).toMatch(/<input type="checkbox" checked=""[^>]*\/>Corner premium/)
    expect(out).toMatch(/<input type="checkbox"[^>]*\/>Power backup/)
    expect(out).toContain('Villa type')
    expect(out).toContain('Construction rate')
  })
  it('uses the admin wording for headings, rows, the maintenance period and the terms', () => {
    const labels = { sheetTitle: 'Quotation', grandTotal: 'Payable', gstHeading: 'Taxes', maintenancePeriodYears: 'over {count} yrs', termsPeriodYears: '{count} yrs', noRates: 'No rate card' }
    const out = text(sheet(unit(), { ...RATES, labels, terms: ['Maintenance for {maintenancePeriod}.'] }))
    expect(out).toContain('Quotation')
    expect(out).toContain('Payable')
    expect(out).toContain('Taxes')
    expect(out).toContain('Maintenance over 2 yrs')
    expect(out).toContain('Maintenance for 2 yrs.')
    expect(text(sheet(unit(), null))).toContain('Rates are not set yet.')
    expect(text(renderToStaticMarkup(createElement(UnitCostSheet, { unit: unit(), rates: null, leads: [], clubCandidates: [], canChangeStatus: false, canEditPricing: false, canBook: false, onStatus: noop, onPricing: noop, onBook: noop, onClub: noop, onBack: noop })))).toContain('Rates are not set yet.')
  })
  it('shows the template title, validity and footer', () => {
    const out = text(sheet(unit(), { ...RATES, costSheetTemplate: { title: 'Offer', validityDays: 15, footer: 'Subject to RERA.' } }))
    expect(out).toContain('Offer')
    expect(out).toContain('This cost sheet is valid for 15 days.')
    expect(out).toContain('Subject to RERA.')
  })
  it('warns when the plot area is missing, in the admin wording when set', () => {
    const missing = unit({ plotArea: Number.NaN, buaOverride: 2000 })
    expect(text(sheet(missing))).toContain('Plot area missing — PLC, infra and plot-based premiums are shown as ₹0')
    expect(text(sheet(missing, { ...RATES, labels: { warningPlotAreaMissing: 'Enter the plot area' } }))).toContain('Enter the plot area')
    expect(text(sheet(unit()))).not.toContain('Plot area missing')
  })
  it('shows the villa type, prices from it and mounts the floor plan panel', () => {
    const out = sheet(unit({ villaTypeId: 'v3' }))
    expect(out).toContain('3BHK East')
    expect(out).toContain('floor-plan')
    expect(text(out)).toContain('Villa type')
    expect(sheet(unit())).not.toContain('floor-plan')
  })
})

describe('C1.1 rates page', () => {
  const page = (rates: Rates) => renderToStaticMarkup(createElement(RatesPage, { value: { rates }, onSave: noop }))
  it('edits premiums, charges, fixed schedule rows, template and wording', () => {
    const out = page({ ...RATES, labels: { 'field.baseRate': 'Land rate' }, schedule: { ...DEFAULT_SCHEDULE_FOR_TEST, fixedRows: { ats: { particulars: 'ATS stage' } } }, costSheetTemplate: { title: 'Offer' } })
    expect(out).toContain('Land rate')
    expect(out).toContain('value="Corner premium"')
    expect(out).toContain('value="Power backup"')
    expect(out).toContain('aria-label="Premium GST rate"')
    expect(out).toContain('value="ATS stage"')
    expect(out).toContain('value="Offer"')
    expect(out).toContain('Cost sheet wording')
  })
  it('keeps the standard field labels without admin wording', () => {
    expect(page(RATES)).toContain('Base rate (per sq ft BUA)')
  })
})

const DEFAULT_SCHEDULE_FOR_TEST = (await import('../crm/paymentSchedule')).DEFAULT_SCHEDULE

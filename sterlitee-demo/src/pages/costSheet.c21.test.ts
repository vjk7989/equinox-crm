import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/storage', () => ({ getDownloadURL: vi.fn(), ref: vi.fn() }))
vi.mock('../firebase', () => ({ storage: {}, db: {} }))
vi.mock('firebase/firestore', () => ({ collection: vi.fn(), onSnapshot: vi.fn(), query: vi.fn(), where: vi.fn() }))

const { PriceHistoryList, formatHistoryValue } = await import('../crm/PriceHistoryPanel')
const { RatesPage } = await import('./Rates')
type Rates = import('../crm/pricing').Rates

const RATES: Rates = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150, gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000,
  maintenanceRate: 4, maintenanceMonths: 24, corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2, far: [], sizes: [], plc: [],
}

describe('C2.1 price history UI', () => {
  it('lists changes newest first with old value, new value, who and why', () => {
    const html = renderToStaticMarkup(createElement(PriceHistoryList, { entries: [
      { scope: 'project', subjectId: 'rates', field: 'baseRate', from: 10000, to: 11000, effectiveFrom: Date.UTC(2026, 11, 1), by: 'a@x.com', reason: 'Offer', at: 1 },
      { scope: 'project', subjectId: 'rates', field: 'legal', from: 1, to: 2, effectiveFrom: Date.UTC(2026, 11, 9), by: '', reason: '', at: 2 },
    ] }))
    expect(html.indexOf('legal')).toBeLessThan(html.indexOf('baseRate'))
    expect(html).toContain('2026-12-01')
    expect(html).toContain('11000')
    expect(html).toContain('a@x.com')
    expect(html).toContain('Offer')
  })
  it('shows text, not markup, for admin-entered reasons', () => {
    const html = renderToStaticMarkup(createElement(PriceHistoryList, { entries: [{ scope: 'villa', subjectId: 'U1', field: 'plc', from: null, to: 'East', effectiveFrom: 0, by: 'x', reason: '<img src=x onerror=1>', at: 1 }] }))
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;img')
  })
  it('says so when there is no history', () => {
    expect(renderToStaticMarkup(createElement(PriceHistoryList, { entries: [] }))).toContain('No price changes recorded yet.')
  })
  it('formats overrides and lists', () => {
    expect(formatHistoryValue({ basis: 'sqft', value: 12000 })).toBe('basis sqft · value 12000')
    expect(formatHistoryValue(['a', 'b'])).toBe('a, b')
    expect(formatHistoryValue(null)).toBe('—')
  })
  it('the rates page asks for a reason, keeps Save off until one is typed and shows the history panel', () => {
    const html = renderToStaticMarkup(createElement(RatesPage, { value: { rates: RATES }, onSave: () => undefined }))
    expect(html).toContain('Reason (required to save)')
    expect(html).toMatch(/<button class="btn pri" disabled="">Save rates/)
    expect(html).toContain('Price history')
  })
})

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The page has no DOM test library, so the reason field's state is seeded through useState (RatesPage's 2nd '' state is the reason).
const seed = vi.hoisted(() => ({ reason: undefined as string | undefined, blankStates: 0 }))
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>()
  const useState = ((initial: unknown) => {
    if (initial === '') {
      seed.blankStates += 1
      if (seed.blankStates === 2 && seed.reason !== undefined) return actual.useState(seed.reason)
    }
    return actual.useState(initial)
  }) as typeof actual.useState
  return { ...actual, default: { ...actual, useState }, useState }
})
vi.mock('firebase/storage', () => ({ getDownloadURL: vi.fn(), ref: vi.fn() }))
vi.mock('../firebase', () => ({ storage: {}, db: {} }))
vi.mock('firebase/firestore', () => ({ collection: vi.fn(), onSnapshot: vi.fn(), query: vi.fn(), where: vi.fn() }))

const { PriceHistoryList, PriceHistoryPanel } = await import('../crm/PriceHistoryPanel')
const { RatesPage } = await import('./Rates')
type Rates = import('../crm/pricing').Rates
type Entry = import('../../functions/src/crm/priceHistoryLib').PriceHistoryEntry

const RATES: Rates = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150, gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000,
  maintenanceRate: 4, maintenanceMonths: 24, corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2, far: [], sizes: [], plc: [],
}
const entry = (patch: Partial<Entry>): Entry => ({ scope: 'villa', subjectId: 'U1', field: 'plc', from: null, to: 'East', effectiveFrom: 0, by: 'x', reason: 'r', at: 1, ...patch })
const list = (entries: Entry[], empty?: string) => renderToStaticMarkup(createElement(PriceHistoryList, { entries, ...(empty ? { empty } : {}) }))
const saveButton = (html: string) => html.match(/<button class="btn pri"[^>]*>(?:Save rates|Saving…|Saved)<\/button>/)?.[0] ?? ''
beforeEach(() => { seed.reason = undefined; seed.blankStates = 0 })

describe('C2.1 price history panel edges', () => {
  it('markup in by, field, old/new values and object keys renders as text', () => {
    const html = list([entry({ by: '<b>x</b>', field: '<svg onload=1>', from: '<script>a()</script>', to: { '<i>k</i>': '<u>v</u>' }, reason: '"><img src=x>' })])
    for (const tag of ['<b>', '<svg', '<script', '<i>', '<u>', '<img']) expect(html).not.toContain(tag)
    expect(html).toContain('&lt;script&gt;')
    expect(html).toContain('&lt;img')
  })
  it('an empty history shows a friendly state, with a custom message when given, and no table', () => {
    expect(list([])).toContain('No price changes recorded yet.')
    expect(list([])).not.toContain('<table')
    expect(list([], 'Nothing changed for this villa.')).toContain('Nothing changed for this villa.')
  })
  it('the live panel starts on the friendly empty state, also for a blank subject', () => {
    expect(renderToStaticMarkup(createElement(PriceHistoryPanel, { subjectId: '' }))).toContain('No price changes recorded yet.')
    expect(renderToStaticMarkup(createElement(PriceHistoryPanel, { subjectId: 'U1', title: 'Price history of this villa' }))).toContain('Price history of this villa')
  })
  it('blank who/why show a dash, a non-finite effective date shows blank instead of Invalid Date', () => {
    const html = list([entry({ by: '', reason: '', effectiveFrom: Number.NaN })])
    expect(html).not.toContain('Invalid')
    expect(html.match(/<td>—<\/td>/g)?.length).toBeGreaterThanOrEqual(3)
  })
  it('the effective date is shown as the IST calendar date (an IST-midnight start is that day, not the day before)', () => {
    expect(list([entry({ effectiveFrom: Date.parse('2027-01-01T00:00:00+05:30') })])).toContain('2027-01-01')
  })
})

describe('C2.1 rates page reason', () => {
  it('control: a typed reason enables Save on valid rates (proves the seeded state reaches the button)', () => {
    seed.reason = 'Festival offer'
    const html = renderToStaticMarkup(createElement(RatesPage, { value: { rates: RATES }, onSave: () => undefined }))
    expect(saveButton(html)).not.toBe('')
    expect(saveButton(html)).not.toContain('disabled')
  })
  it('Save stays disabled when the reason is only spaces, tabs or newlines', () => {
    for (const blank of ['   ', '\t', ' \n ']) {
      seed.reason = blank
      seed.blankStates = 0
      const html = renderToStaticMarkup(createElement(RatesPage, { value: { rates: RATES }, onSave: () => undefined }))
      expect(saveButton(html), JSON.stringify(blank)).toContain('disabled=""')
    }
  })
  it('offers an optional effective date input', () => {
    const html = renderToStaticMarkup(createElement(RatesPage, { value: { rates: RATES }, onSave: () => undefined }))
    expect(html).toContain('Prices apply from (optional)')
    expect(html).toMatch(/<input type="date"/)
  })
})

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Documents } from '../auth/documents'
import { ROLES, type Role } from '../auth/roles'
import type { Unit } from '../data'
import { RECORD_STORES } from '../data/records'
import type { CostSheet, Rates } from './pricing'

const activity = vi.hoisted(() => ({ createActivity: vi.fn() }))
vi.mock('../auth/leadActivities', () => activity)

import { buildInventoryValue, costSheetSummary } from './inventoryActions'
import { Inventory } from '../pages/Inventory'

// A3: user-visible "Plot" wording is replaced by "Villa"; code identifiers (plotArea, plot1, clubPlots, 'plot-asc') stay.
const RATES: Rates = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150,
  gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000, maintenanceRate: 4, maintenanceMonths: 24,
  corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [{ dimension: '30 X 50', facing: 'East', bua: 3000 }],
  sizes: [{ dimension: '30 X 50', plotArea: 1500 }],
  plc: [],
}
const unit = (unitNo: string, extra: Partial<Unit> = {}): Unit => ({
  id: `U-RP-${unitNo}`, project: 'Sterlitee Regal Park', tower: '', floor: 0, unitNo, config: 'Villa', carpet: 0, sba: 0,
  facing: 'East', price: 0, rate: 0, status: 'Available', rera: '', plotArea: 1500, buaOverride: 0, ...extra,
})
const PLOT_WORD = /\bplots?\b/i

beforeEach(() => {
  vi.clearAllMocks()
  activity.createActivity.mockResolvedValue({ ok: true, data: {} })
})

describe('A3 costSheetSummary text', () => {
  const sheet = { bua: 3000, totalVillaCost: 100000, perSqft: 50, gstLegalTotal: 1000, grandTotal: 101000 } as CostSheet
  it('uses "Villa area" and never "Plot"', () => {
    const text = costSheetSummary(unit('51'), sheet)
    expect(text).toContain('Villa area: 1500 sq ft')
    expect(text).not.toMatch(PLOT_WORD)
  })
  it('clubbed unit summary has no "Plot" either', () => {
    const text = costSheetSummary(unit('51 & 52', { plotArea: 3000, plot1: '51', plot2: '52' }), sheet)
    expect(text).not.toMatch(PLOT_WORD)
    expect(text.split('\n')[0]).toBe('Sterlitee Regal Park - Villa 51 & 52')
  })
  it('zero / empty area still renders the Villa label', () => {
    expect(costSheetSummary(unit('1', { plotArea: 0 }), sheet)).toContain('Villa area: 0 sq ft')
  })
})

describe('A3 clubbing notice', () => {
  function setup() {
    const docs: Record<string, unknown> = {
      inventory: RECORD_STORES.inventory.fromRemote({ added: [unit('51'), unit('52')] }),
      deals: RECORD_STORES.deals.empty,
      rates: { rates: RATES },
    }
    const notify = vi.fn()
    const value = buildInventoryValue({
      documents: { ...docs } as unknown as Documents,
      updateDocument: vi.fn((id: string, mutation: (doc: unknown) => unknown) => { docs[id] = mutation(docs[id]) }) as never,
      store: { leads: [] },
      role: ROLES.find(item => item.id === 'admin') as Role,
      user: { email: 'boss@sterlitee.com', name: 'Boss' },
      notify,
    })
    return { value, notify }
  }
  it('notifies "Clubbed villas …" without the word plot', () => {
    const { value, notify } = setup()
    value.clubPlots('U-RP-52', 'U-RP-51')
    expect(notify).toHaveBeenCalledWith('Clubbed villas 51 & 52')
    for (const [message] of notify.mock.calls) expect(String(message)).not.toMatch(PLOT_WORD)
  })
  it('code identifier clubPlots is unaffected (still exported on the value)', () => {
    expect(typeof setup().value.clubPlots).toBe('function')
  })
})

describe('A3 Inventory render', () => {
  const html = (units: Unit[], rates: Rates | null) => renderToStaticMarkup(createElement(Inventory, { units, rates, onOpen: () => undefined }))
  const visibleText = (markup: string) => markup.replace(/<[^>]*>/g, ' ')
  it('grid view shows Villa labels and no Plot text', () => {
    const markup = html([unit('51'), unit('52 & 53', { plot1: '52', plot2: '53', plotArea: 3000 })], RATES)
    expect(markup).toContain('Total Villas')
    expect(visibleText(markup)).not.toMatch(PLOT_WORD)
  })
  it('empty inventory, no rates: no Plot text', () => {
    const markup = html([], null)
    expect(visibleText(markup)).not.toMatch(PLOT_WORD)
    // attributes (aria-label, placeholder, title) are user-visible too
    const attributes = [...markup.matchAll(/(?:aria-label|placeholder|title|alt)="([^"]*)"/g)].map(match => match[1])
    expect(attributes.filter(text => PLOT_WORD.test(text))).toEqual([])
  })
})

// Source scan: catches table view, modals and validation strings that are hard to render here.
const FILES = ['../pages/Inventory.tsx', '../pages/UnitCostSheet.tsx', './inventoryActions.ts', '../pages/Rates.tsx']
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
const stripComments = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1')

describe('A3 source scan', () => {
  it.each(FILES)('%s has no capitalised "Plot"/"Plots" word', file => {
    const hits = stripComments(read(file)).split('\n').filter(line => /\bPlots?\b/.test(line))
    expect(hits).toEqual([])
  })

  it.each(FILES)('%s has no lowercase plot word in string literals or JSX text', file => {
    // Excludes identifiers (plotArea, plot1, firstPlot) and kebab-case keys like 'plot-asc'.
    const hits = stripComments(read(file)).split('\n').filter(line => /(?<![\w'"`-])plots?(?![\w-])/.test(line))
    expect(hits).toEqual([])
  })

  it.each(FILES)('%s still uses "Villa" in user text', file => {
    expect(read(file)).toMatch(/Villa/)
  })

  it('code identifiers are unaffected', () => {
    expect(read('./inventoryActions.ts')).toContain('clubPlots')
    expect(read('../pages/Rates.tsx')).toContain('plotArea')
    expect(read('../pages/Inventory.tsx')).toContain("'plot-asc'")
  })
})

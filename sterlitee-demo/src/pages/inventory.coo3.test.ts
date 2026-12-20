import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Unit } from '../data'
import type { Rates } from '../crm/pricing'
import { Inventory } from './Inventory'
import { isPlaceholder, layoutTiles, mapSize, statusFill } from './siteMapSvg'

// A10: villa cards show area ('–' when 0), facing and the rate-card price; Site map tab only with a path.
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
const render = (units: Unit[], rates: Rates | null, siteMapPath?: string, role?: string) =>
  renderToStaticMarkup(createElement(Inventory, { units, rates, onOpen: () => undefined, ...(siteMapPath === undefined ? {} : { siteMapPath }), ...(role ? { actions: { role } } : {}) }))
const tiles = (markup: string) => [...markup.matchAll(/<button class="inv-tile[^"]*">([\s\S]*?)<\/button>/g)].map(match => match[1].replace(/<[^>]*>/g, '|'))

describe('A10 villa cards', () => {
  it('area and facing shown', () => {
    const [tile] = tiles(render([unit('7')], RATES))
    expect(tile).toContain('1500 sq ft · East')
  })

  it.each([0, -5, Number.NaN])('area %s shows a dash, never "0 sq ft"', plotArea => {
    const [tile] = tiles(render([unit('7', { plotArea })], RATES))
    expect(tile).toContain('– · East')
    expect(tile).not.toMatch(/0 sq ft|NaN/)
  })

  it('missing facing shows a dash', () => {
    const [tile] = tiles(render([unit('7', { facing: '' })], RATES))
    expect(tile).toContain('1500 sq ft · –')
  })

  it('rate-card price is shown when rates are set', () => {
    const [tile] = tiles(render([unit('7')], RATES))
    expect(tile).toMatch(/₹/)
  })

  it('no rates: price is a dash', () => {
    const [tile] = tiles(render([unit('7')], null))
    const parts = tile.split('|').filter(Boolean)
    expect(parts[parts.length - 1]).toBe('–')
  })

  it('unpriceable unit (no matching rate row) shows a dash, not ₹0 or NaN', () => {
    const [tile] = tiles(render([unit('7', { plotArea: 0, facing: '' })], RATES))
    expect(tile).not.toMatch(/NaN|₹0\b|undefined/)
  })
})

describe('A10 Site map tab (always shown; placeholder layout without a path)', () => {
  // The map view is behind useState, which server rendering cannot switch; the layout itself is covered via siteMapSvg below.
  it.each([undefined, ''])('tab shown when siteMapPath is %j, and no Storage image is rendered', path => {
    const markup = render([unit('7')], RATES, path)
    expect(markup).toContain('Site map')
    expect(markup).not.toContain('<img')
    expect(markup).toContain('inv-tile')
  })

  it('tab shown when a path is set, grid still the default view', () => {
    const markup = render([unit('7')], RATES, 'maps/regal.png')
    expect(markup).toContain('Site map')
    expect(markup).toContain('inv-tile')
    expect(markup).not.toContain('<img')
  })
})

describe('A10 placeholder layout (siteMapSvg)', () => {
  const statuses = [{ id: 'Available', label: 'Available' }, { id: 'Sold', label: 'Sold' }, { id: 'c-reserved', label: 'Reserved', color: 'purple' }, { id: 'c-nocolor', label: 'No colour', color: 'neon' }]
  const mapUnit = (unitNo: string, status = 'Available') => ({ id: `U-${unitNo}`, unitNo, status })

  it('villas sort numerically: 9 before 10, 2 before 10', () => {
    expect(layoutTiles([mapUnit('10'), mapUnit('9'), mapUnit('2')], statuses).map(tile => tile.label)).toEqual(['2', '9', '10'])
  })

  it('clubbed "51 & 52" is labelled 51/52 and sorts by its first number', () => {
    const tiles = layoutTiles([mapUnit('53'), mapUnit('51 & 52'), mapUnit('50')], statuses)
    expect(tiles.map(tile => tile.label)).toEqual(['50', '51/52', '53'])
  })

  it('"51&52" without spaces is labelled 51/52 too', () => {
    expect(layoutTiles([mapUnit('51&52')], statuses)[0].label).toBe('51/52')
  })

  it('non-numeric unit numbers do not crash and keep a stable order', () => {
    const tiles = layoutTiles([mapUnit('B'), mapUnit('A'), mapUnit('3')], statuses)
    expect(tiles.map(tile => tile.label)).toEqual(['A', 'B', '3'])
  })

  it('unknown status is grey; an unknown colour name falls back too', () => {
    expect(statusFill('Mystery', statuses)).toBe('#9aa3af')
    expect(statusFill('c-nocolor', statuses)).toBe('#9aa3af')
    expect(statusFill('', [])).toBe('#9aa3af')
  })

  it('built-in and admin colours', () => {
    expect(statusFill('Available', statuses)).toBe('#2e9f5b')
    expect(statusFill('c-reserved', statuses)).toBe('#8b5cf6')
  })

  it('empty inventory: no tiles, but a valid non-zero canvas', () => {
    expect(layoutTiles([], statuses)).toEqual([])
    const size = mapSize(0)
    expect(size.width).toBeGreaterThan(0)
    expect(size.height).toBeGreaterThan(0)
  })

  it('wraps after 8 columns without overlap', () => {
    const tiles = layoutTiles(Array.from({ length: 9 }, (_, index) => mapUnit(String(index + 1))), statuses)
    expect(tiles[8].x).toBe(tiles[0].x)
    expect(tiles[8].y).toBeGreaterThan(tiles[0].y)
    expect(mapSize(9)).toEqual(mapSize(16))
    expect(mapSize(8).height).toBeLessThan(mapSize(9).height)
  })

  it("does not reorder the caller's array", () => {
    const units = [mapUnit('10'), mapUnit('9')]
    layoutTiles(units, statuses)
    expect(units.map(item => item.unitNo)).toEqual(['10', '9'])
  })
})

describe('A10 "Price not confirmed" badge', () => {
  it.each([[1, true], [true, true], ['1', false], ['true', false], [0, false], [false, false], [null, false], [undefined, false]])('placeholder %j -> %s', (placeholder, expected) => {
    expect(isPlaceholder({ placeholder })).toBe(expected)
  })

  it.each([null, undefined, 'x', 5])('non-object record %j -> false', record => expect(isPlaceholder(record)).toBe(false))

  it('badge shows on the villa card only for placeholder 1/true', () => {
    const markup = render([unit('7', { placeholder: 1 } as Partial<Unit>), unit('8', { placeholder: true } as Partial<Unit>), unit('9', { placeholder: 'true' } as unknown as Partial<Unit>), unit('10')], RATES, undefined, 'admin')
    const cards = tiles(markup)
    expect(cards.map(card => card.includes('Price not confirmed'))).toEqual([true, true, false, false])
  })

  it('badge is hidden from roles that cannot edit pricing', () => {
    const cards = tiles(render([unit('7', { placeholder: 1 } as Partial<Unit>)], RATES, undefined, 'executive'))
    expect(cards.map(card => card.includes('Price not confirmed'))).toEqual([false])
  })
})

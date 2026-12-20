import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/storage', () => ({ getDownloadURL: vi.fn(() => new Promise(() => {})), ref: vi.fn() }))
vi.mock('../firebase', () => ({ storage: {} }))

const { FloorPlanPanel } = await import('./FloorPlanPanel')
const { sanitizeVillaTypes } = await import('../../functions/src/crm/villaTypesLib')

const make = (extra: Record<string, unknown>) => sanitizeVillaTypes([{ id: 'v3', label: '3BHK', config: '', bua: 2000, carpet: 1500, specs: [], floorPlans: [], priceBasis: {}, active: true, ...extra }])[0]
const html = (type: unknown, labels?: Record<string, string>) => renderToStaticMarkup(createElement(FloorPlanPanel, { type: type as never, labels }))

describe('D1.2 FloorPlanPanel edges', () => {
  it('empty state for null and undefined type, with admin wording', () => {
    expect(html(null)).toContain('No villa type assigned')
    expect(html(undefined, { empty: 'Pick a type first' })).toContain('Pick a type first')
    expect(html(null)).not.toContain('tablist')
  })
  it('type with no plans: no tablist, no loading text, still shows BUA and carpet', () => {
    const out = html(make({}))
    expect(out).not.toContain('role="tablist"')
    expect(out).not.toContain('Loading plan')
    expect(out).toContain('BUA: 2000 sq ft')
    expect(out).toContain('Carpet: 1500 sq ft')
  })
  it('zero BUA / carpet are hidden', () => {
    const out = html(make({ bua: 0, carpet: 0 }))
    expect(out).not.toContain('BUA')
    expect(out).not.toContain('Carpet')
  })
  it('one tab per plan label, first selected', () => {
    const out = html(make({ floorPlans: [{ label: 'Ground', path: 'villa-types/v3/g.pdf' }, { label: 'First', path: 'villa-types/v3/f.pdf' }, { label: 'Terrace', path: 'villa-types/v3/t.pdf' }] }))
    expect(out.match(/role="tab"/g)).toHaveLength(3)
    expect(out.match(/aria-selected="true"/g)).toHaveLength(1)
    expect(out.indexOf('Ground')).toBeLessThan(out.indexOf('Terrace'))
    expect(out).toContain('Loading plan')
  })
  it('labels override BUA / carpet / loading wording', () => {
    const out = html(make({ floorPlans: [{ label: 'G', path: 'villa-types/v3/g.png' }] }), { bua: 'Built-up', carpet: 'Usable', loading: 'Wait…' })
    expect(out).toContain('Built-up: 2000')
    expect(out).toContain('Usable: 1500')
    expect(out).toContain('Wait…')
  })
  it('escapes HTML in type label, plan label and specs', () => {
    const evil = '<img src=x onerror=alert(1)>'
    const out = html(make({ label: evil, specs: [{ label: evil, value: '<script>x()</script>' }], floorPlans: [{ label: evil, path: 'villa-types/v3/g.png' }] }))
    expect(out).not.toContain('<img src=x')
    expect(out).not.toContain('<script>')
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })
  it('specs table renders each row; blank-value spec keeps its label', () => {
    const out = html(make({ specs: [{ label: 'Flooring', value: 'Vitrified' }, { label: 'Doors', value: '' }] }))
    expect(out.match(/<tr>/g)).toHaveLength(2)
    expect(out).toContain('Doors')
  })
  it('very long names render without throwing and wrap', () => {
    const long = 'W'.repeat(500)
    const out = html(make({ label: long, specs: [{ label: long, value: long }] }))
    // DS-A7: the wrap rule moved from inline style to crm-core.css
    expect(out).toContain('class="fp-specs"')
    expect(readFileSync(new URL('../styles/crm-core.css', import.meta.url), 'utf8')).toMatch(/\.fp-specs\{overflow-wrap:anywhere/)
    expect(out).toContain('W'.repeat(60))
  })
  it('hand-built type with duplicate plan paths still renders both tabs', () => {
    const type = { ...make({}), floorPlans: [{ label: 'A', path: 'villa-types/v3/a.png', kind: 'image' }, { label: 'B', path: 'villa-types/v3/a.png', kind: 'image' }] }
    expect(html(type).match(/role="tab"/g)).toHaveLength(2)
  })
})

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { sanitizeVillaTypes } from '../../../functions/src/crm/villaTypesLib'
import { VillaTypeAssign, buaEffect, type AssignUnit } from './VillaTypeAssign'

const types = sanitizeVillaTypes([
  { id: 'a', label: 'Type A', bua: 2000, carpet: 1500, priceBasis: { buaOverride: 2100 }, active: true },
  { id: 'b', label: 'Type B', bua: 1800, carpet: 1400, priceBasis: {}, active: true },
  { id: 'old', label: 'Retired', bua: 1700, carpet: 1300, priceBasis: {}, active: false },
  { id: 'zero', label: 'No area', bua: 0, carpet: 0, priceBasis: {}, active: true },
])
const byId = (id: string) => types.find(t => t.id === id)
const html = (units: AssignUnit[], extra: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(VillaTypeAssign, { units, types, onAssign: () => {}, ...extra }))

describe('D2.1 buaEffect', () => {
  it('no type: nothing to preview', () => {
    expect(buaEffect({ id: 'u', bua: 2000 }, undefined)).toEqual({ from: 2000, to: undefined, changed: false })
  })
  it('unit without bua and a type: changed, from undefined', () => {
    expect(buaEffect({ id: 'u' }, byId('b'))).toEqual({ from: undefined, to: 1800, changed: true })
  })
  it('buaOverride is the preview target, not bua', () => {
    expect(buaEffect({ id: 'u', bua: 2000 }, byId('a'))).toEqual({ from: 2000, to: 2100, changed: true })
  })
  it('same value is not a change', () => {
    expect(buaEffect({ id: 'u', bua: 1800 }, byId('b')).changed).toBe(false)
  })
  it('type with no area gives no target', () => {
    expect(buaEffect({ id: 'u', bua: 1800 }, byId('zero'))).toEqual({ from: 1800, to: undefined, changed: false })
  })
  it('unit bua of 0 vs type bua counts as a change', () => {
    expect(buaEffect({ id: 'u', bua: 0 }, byId('b')).changed).toBe(true)
  })
})

describe('D2.1 VillaTypeAssign render', () => {
  it('empty units: empty state, no select', () => {
    const out = html([])
    expect(out).toContain('No villas')
    expect(out).not.toContain('<select')
  })
  it('inactive types are hidden from the picker but still label units that have them', () => {
    const out = html([{ id: 'u1', villaTypeId: 'old' }])
    expect(out).not.toContain('<option value="old"')
    expect(out).toContain('Retired')
    expect(out).toContain('<option value="a"')
  })
  it('offers a clear option and a placeholder', () => {
    const out = html([{ id: 'u1' }])
    expect(out).toContain('<option value="__none">No type (clear)</option>')
    expect(out).toContain('<option value="" selected="">Choose a type</option>')
  })
  it('apply button disabled until a type is picked, and counts selected visible units', () => {
    const out = html([{ id: 'u1' }, { id: 'u2' }], { initialSelected: ['u1', 'u2', 'ghost'] })
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>Assign \(2\)<\/button>/)
  })
  it('duplicate unit ids render without throwing', () => {
    expect(() => html([{ id: 'u1' }, { id: 'u1' }])).not.toThrow()
  })
  it('no BUA preview before a type is picked', () => {
    expect(html([{ id: 'u1', bua: 2000 }], { initialSelected: ['u1'] })).not.toContain('data-effect')
  })
  it('falls back to id when label missing; unknown villaTypeId shows nothing', () => {
    const out = html([{ id: 'VILLA-7', villaTypeId: 'missing' }])
    expect(out).toContain('VILLA-7')
    expect(out).not.toContain('undefined')
  })
  it('escapes HTML in unit and type labels', () => {
    const evil = sanitizeVillaTypes([{ id: 'x', label: '<b>x</b>', bua: 1, carpet: 1, active: true }])
    const out = renderToStaticMarkup(createElement(VillaTypeAssign, { units: [{ id: 'u', label: '<script>1</script>', villaTypeId: 'x' }], types: evil, onAssign: () => {} }))
    expect(out).not.toContain('<script>')
    expect(out).toContain('&lt;b&gt;x&lt;/b&gt;')
  })
})

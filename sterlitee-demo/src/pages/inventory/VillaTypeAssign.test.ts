import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { sanitizeVillaTypes } from '../../../functions/src/crm/villaTypesLib'
import { VillaTypeAssign, buaEffect } from './VillaTypeAssign'

const types = sanitizeVillaTypes([
  { id: 'a', label: 'Type A', bua: 2000, carpet: 1500, priceBasis: { buaOverride: 2100 }, active: true },
  { id: 'b', label: 'Type B', bua: 3000, carpet: 0, priceBasis: {}, active: false },
])
const units = [{ id: 'V1', label: 'Villa 1', bua: 1900, villaTypeId: 'b' }, { id: 'V2', bua: 2100 }]

describe('buaEffect', () => {
  it('uses the price-basis BUA, falling back to the type BUA', () => {
    expect(buaEffect(units[0], types[0])).toEqual({ from: 1900, to: 2100, changed: true })
    expect(buaEffect(units[1], types[0])).toEqual({ from: 2100, to: 2100, changed: false })
    expect(buaEffect(units[0], types[1]).to).toBe(3000)
    expect(buaEffect(units[0], undefined)).toEqual({ from: 1900, to: undefined, changed: false })
  })
})

describe('VillaTypeAssign', () => {
  it('lists villas and only active types, with 44px targets', () => {
    const html = renderToStaticMarkup(createElement(VillaTypeAssign, { units, types, onAssign: () => {} }))
    expect(html).toContain('Villa 1')
    expect(html).toContain('>V2<')
    expect(html).toContain('Type A')
    expect(html).not.toContain('>Type B</option>')
    expect(html).toContain('inv-tap')
    expect(readFileSync(new URL('../../inventory.css', import.meta.url), 'utf8')).toContain('.inv-tap{min-height:var(--h-touch)')
    expect(html).toContain('Assign (0)')
  })
  it('shows the BUA preview for selected villas', () => {
    const html = renderToStaticMarkup(createElement(VillaTypeAssign, { units, types, onAssign: () => {}, initialSelected: ['V1'] }))
    expect(html).toContain('Assign (1)')
  })
  it('shows an empty state and admin wording', () => {
    expect(renderToStaticMarkup(createElement(VillaTypeAssign, { units: [], types, onAssign: () => {}, labels: { noUnits: 'Nothing here' } }))).toContain('Nothing here')
  })
})

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/storage', () => ({ getDownloadURL: vi.fn(), ref: vi.fn() }))
vi.mock('../firebase', () => ({ storage: {} }))

const { FloorPlanPanel } = await import('./FloorPlanPanel')
const { sanitizeVillaTypes } = await import('../../functions/src/crm/villaTypesLib')

const [type] = sanitizeVillaTypes([{ id: 'v3', label: '3BHK East', config: '', bua: 2000, carpet: 1500, specs: [{ label: 'Flooring', value: 'Vitrified' }],
  floorPlans: [{ label: 'Ground', path: 'villa-types/v3/g.png', kind: 'image' }, { label: 'First', path: 'villa-types/v3/f.pdf', kind: 'pdf' }], priceBasis: {}, active: true }])

describe('FloorPlanPanel', () => {
  it('shows the empty state without a type, with admin wording when given', () => {
    expect(renderToStaticMarkup(createElement(FloorPlanPanel, { type: null }))).toContain('No villa type assigned')
    expect(renderToStaticMarkup(createElement(FloorPlanPanel, { type: undefined, labels: { empty: 'Pick a type' } }))).toContain('Pick a type')
  })
  it('renders a tab per plan label, areas and the specs table', () => {
    const html = renderToStaticMarkup(createElement(FloorPlanPanel, { type }))
    expect(html).toContain('>Ground</button>')
    expect(html).toContain('>First</button>')
    expect(html).toContain('BUA: 2000 sq ft')
    expect(html).toContain('Carpet: 1500 sq ft')
    expect(html).toContain('Vitrified')
    expect(html).toContain('min-height:44px')
  })
})

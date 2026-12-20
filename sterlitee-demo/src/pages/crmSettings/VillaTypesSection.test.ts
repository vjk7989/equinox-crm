import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/storage', () => ({ ref: vi.fn(), uploadBytes: vi.fn() }))
vi.mock('../../firebase', () => ({ storage: {} }))

const { VillaTypesSection, newTypeId } = await import('./VillaTypesSection')
const { villaTypeSections } = await import('./villaTypeSections')
const { sanitizeVillaTypes } = await import('../../../functions/src/crm/villaTypesLib')

const types = sanitizeVillaTypes([{ id: 'v3', label: '3BHK East', config: '3 BHK', bua: 2000, carpet: 1500, active: false, specs: [], floorPlans: [], priceBasis: {} }])
const render = (villaTypes: unknown[], rates: unknown = null) => renderToStaticMarkup(createElement(VillaTypesSection, { settings: { villaTypes } as never, save: () => {}, notify: () => {}, roles: [], rates: rates as never }))

describe('VillaTypesSection', () => {
  it('is registered as a settings section', () => {
    expect(villaTypeSections).toEqual([expect.objectContaining({ id: 'villa-types', title: 'Villa types' })])
  })
  it('shows the empty state, the actions and 44px targets', () => {
    const html = render([])
    expect(html).toContain('No villa types yet.')
    expect(html).toContain('Add villa type')
    expect(html).toContain('Start from rate card')
    expect(html).toContain('cset-tap')
    expect(readFileSync(new URL('../../styles/crm-settings.css', import.meta.url), 'utf8')).toContain('.cset-tap{min-height:var(--h-touch)}')
  })
  it('lists types with hidden ones marked and the rate-card button enabled with rates', () => {
    const html = render(types, { far: [], sizes: [] })
    expect(html).toContain('3BHK East')
    expect(html).toContain('Hidden')
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>Start from rate card/)
  })
  it('makes unique, valid ids from a label', () => {
    expect(newTypeId('Villa type', [])).toBe('Villa-type')
    expect(newTypeId('Villa type', ['Villa-type'])).toBe('Villa-type-2')
    expect(newTypeId('!!!', [])).toBe('type')
  })
})

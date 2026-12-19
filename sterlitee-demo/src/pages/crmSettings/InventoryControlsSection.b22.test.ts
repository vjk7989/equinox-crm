import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DEFAULT_CRM_SETTINGS } from '../../crm/crmSettings'
import { InventoryControlsSection } from './InventoryControlsSection'
import { inventorySections } from './inventorySections'
import { DealsSection, InventorySection } from './ListSections'
import { SECTIONS } from '../CrmSettings'

const props = { settings: DEFAULT_CRM_SETTINGS, save: () => undefined, notify: () => undefined, roles: [{ id: 'admin', label: 'Admin' }, { id: 'manager', label: 'Manager' }, { id: 'executive', label: 'Executive' }] }
const html = (component: typeof InventoryControlsSection) => renderToStaticMarkup(createElement(component, props))

describe('villa controls section', () => {
  it('is registered once on the settings page', () => {
    expect(inventorySections.map(s => s.id)).toEqual(['villa-controls'])
    expect(SECTIONS.filter(s => s.id === 'villa-controls')).toHaveLength(1)
  })
  it('shows the saved values, roles without admin, and the track and lists', () => {
    const out = html(InventoryControlsSection)
    expect(out).toContain('value="48"')
    expect(out).toContain('value="24"')
    expect(out).toContain('Manager')
    expect(out).not.toContain('>Admin<')
    expect(out).toContain('Sales status')
    for (const title of ['Agreement statuses', 'Registration statuses', 'Construction statuses', 'Restriction types', 'Owner parties']) expect(out).toContain(title)
  })
  it('lists show the hold flag and the closed flag', () => {
    expect(html(InventorySection as never)).toContain('Hold (made by blocking)')
    expect(html(DealsSection as never)).toContain('Closed (deal finished)')
  })
})

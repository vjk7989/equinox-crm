import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_GRE, FIELD_DEFS, sanitizeGre } from '../../../functions/src/crm/greLib'
import { DEFAULT_CRM_SETTINGS } from '../../crm/crmSettings'
import { GRE_PERMISSION_TEXT, GreDeskSection, greErrors, greOf } from './GreDeskSection'
import { greSections } from './greSections'

describe('GRE desk settings section', () => {
  it('is exported for registration and renders toggles, categories and roles', () => {
    expect(greSections[0]).toMatchObject({ id: 'gre-desk', component: GreDeskSection })
    const roles = [{ id: 'manager', label: 'Manager' }, { id: 'gre-desk', label: 'GRE desk' }]
    const html = renderToStaticMarkup(createElement(GreDeskSection, { settings: DEFAULT_CRM_SETTINGS, save: () => undefined, notify: () => undefined, roles }))
    for (const text of Object.values(GRE_PERMISSION_TEXT)) expect(html).toContain(text.label.replace(/'/g, '&#x27;'))
    expect(html).toContain('Direct Walk-in')
    expect(html).toContain('Manager')
    expect(html).not.toContain('GRE desk</label>')
  })
  it('sanitize round-trips the draft and locked fields cannot be disabled', () => {
    const draft = sanitizeGre(DEFAULT_GRE)
    expect(sanitizeGre(draft)).toEqual(draft)
    const tampered = { ...draft, fields: { ...draft.fields, name: { ...draft.fields.name, enabled: false, required: false }, email: { ...draft.fields.email, enabled: false, required: true } } }
    const clean = sanitizeGre(tampered)
    expect(clean.fields.name).toMatchObject({ enabled: true, required: true })
    expect(clean.fields.email).toMatchObject({ enabled: false, required: false })
    for (const entry of FIELD_DEFS.filter(item => item.locked)) expect(sanitizeGre(tampered).fields[entry.key].enabled).toBe(true)
  })
  it('reads defaults when unset and flags blank texts', () => {
    expect(greOf(DEFAULT_CRM_SETTINGS)).toEqual(DEFAULT_GRE)
    expect(greErrors({ ...DEFAULT_GRE, texts: { consent: ' ', doneMessage: 'x' }, hostRoles: [] })).toHaveLength(2)
  })
})

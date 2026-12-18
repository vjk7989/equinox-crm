import { describe, expect, it } from 'vitest'
import { DEFAULT_FORMS, FORM_MODULES, LOCKED_FIELDS, fieldLabel, isFieldRequired, isFieldVisible, sanitizeForms, formLayout } from './formSettings'

describe('formSettings', () => {
  it('locked fields per module', () => {
    expect(LOCKED_FIELDS).toEqual({ leads: ['name', 'phone', 'status', 'exec'], deals: ['customer', 'unit', 'stage', 'value'], visits: ['lead', 'when', 'status'], payments: ['customer', 'amount', 'due'] })
  })

  it.each([undefined, null, 'x', [], {}])('sanitize(%p) -> empty rules', raw => {
    expect(sanitizeForms(raw)).toEqual(DEFAULT_FORMS)
  })

  it('empty rules change nothing: every field visible, built-in required flag, built-in label', () => {
    for (const module of FORM_MODULES) {
      for (const field of ['name', 'city', 'feedback', 'x']) {
        expect(isFieldVisible(DEFAULT_FORMS, module, field)).toBe(true)
        expect(isFieldRequired(DEFAULT_FORMS, module, field, true)).toBe(true)
        expect(isFieldRequired(DEFAULT_FORMS, module, field, false)).toBe(false)
        expect(fieldLabel(DEFAULT_FORMS, module, field, 'Built-in')).toBe('Built-in')
      }
    }
  })

  it('locked fields cannot be hidden or made optional; only the label sticks', () => {
    const forms = sanitizeForms({ leads: { phone: { visible: false, required: false, label: ' Mobile ' }, name: { visible: false } } })
    expect(forms.leads).toEqual({ ...DEFAULT_FORMS.leads, phone: { label: 'Mobile' } })
    expect(isFieldVisible(forms, 'leads', 'phone')).toBe(true)
    expect(isFieldRequired(forms, 'leads', 'phone', true)).toBe(true)
    expect(fieldLabel(forms, 'leads', 'phone', 'Phone')).toBe('Mobile')
  })

  it.each(FORM_MODULES)('%s: every locked field ignores visible/required', module => {
    const raw = Object.fromEntries(LOCKED_FIELDS[module].map(field => [field, { visible: false, required: false }]))
    expect(sanitizeForms({ [module]: raw })[module]).toEqual(DEFAULT_FORMS[module])
  })

  it('a locked field keeps its built-in required flag even if a rule says otherwise (rules are ignored)', () => {
    expect(isFieldRequired({ ...DEFAULT_FORMS, deals: { value: { required: false } } }, 'deals', 'value', true)).toBe(true)
  })

  it('other fields can be hidden, required or relabelled', () => {
    const forms = sanitizeForms({ leads: { city: { visible: false }, email: { required: true, label: 'Work email' } } })
    expect(isFieldVisible(forms, 'leads', 'city')).toBe(false)
    expect(isFieldRequired(forms, 'leads', 'email', false)).toBe(true)
    expect(fieldLabel(forms, 'leads', 'email', 'Email')).toBe('Work email')
  })

  it('a hidden field is never required, even if marked required', () => {
    const forms = sanitizeForms({ leads: { city: { visible: false, required: true } } })
    expect(isFieldRequired(forms, 'leads', 'city', true)).toBe(false)
  })

  it('bad field names, non-object rules and empty rules are dropped; labels clipped to 40', () => {
    const forms = sanitizeForms({ leads: { '1bad': { visible: false }, 'bad-name': { visible: false }, city: 'hide', budget: {}, notes: { label: 'x'.repeat(50) }, email: { visible: 'no' } } })
    expect(Object.keys(forms.leads)).toEqual(['config', 'notes'])
    expect(forms.leads.notes.label).toHaveLength(40)
  })

  it('unknown modules are ignored', () => {
    expect(sanitizeForms({ tasks: { title: { visible: false } } })).toEqual(DEFAULT_FORMS)
  })

  it('at most 60 field rules per module', () => {
    const raw = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`f${i}`, { visible: false }]))
    expect(Object.keys(sanitizeForms({ leads: raw }).leads)).toHaveLength(60)
  })
})

describe('lead form defaults (C4)', () => {
  it('configuration is required by default and the admin can relax it', () => {
    expect(isFieldRequired(sanitizeForms(undefined), 'leads', 'config', false)).toBe(true)
    expect(isFieldRequired(sanitizeForms({ leads: { config: { required: false } } }), 'leads', 'config', false)).toBe(false)
  })

  it('Assigned to is a locked field: required whenever the form asks for it', () => {
    expect(isFieldRequired(sanitizeForms({ leads: { exec: { required: false } } }), 'leads', 'exec', true)).toBe(true)
  })
})

describe('section, order and layout', () => {
  it('keeps a section and order, drops bad ones', () => {
    const forms = sanitizeForms({ leads: { email: { section: ' Contact ', order: '25.4' }, city: { section: 5, order: 'x' } } })
    expect(forms.leads.email).toEqual({ section: 'Contact', order: 25 })
    expect(forms.leads.city).toBeUndefined()
  })
  it('groups by section in order and defaults the section', () => {
    const layout = formLayout([
      { key: 'b', label: 'B', section: 'Profile', order: 30 },
      { key: 'a', label: 'A', section: '', order: 10 },
      { key: 'c', label: 'C', section: 'Details', order: 20 },
      { key: 'd', label: 'D', section: 'Profile', order: 5 },
    ])
    expect(layout.map(group => group.section)).toEqual(['Profile', 'Details'])
    expect(layout[0].fields.map(field => field.key)).toEqual(['d', 'b'])
    expect(layout[1].fields.map(field => field.key)).toEqual(['a', 'c'])
  })
})

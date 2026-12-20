import { describe, expect, it } from 'vitest'
import { DEFAULT_SECTION, LOCKED_FIELDS, fieldLabel, formLayout, isFieldRequired, isFieldVisible, sanitizeForms, type LayoutField } from './formSettings'

// OA1 phase 1 (Dev A): built-in fields editable (label, section, order, shown, required) but locked fields stay locked.
const field = (key: string, order: number, section = '', label = key): LayoutField => ({ key, label, section, order })

describe('sanitizeForms: section and order', () => {
  it('keeps label, section and a rounded order for a built-in field', () => {
    const forms = sanitizeForms({ leads: { email: { label: ' Mail ', section: ' Contact ', order: 2.6, visible: false, required: true } } })
    expect(forms.leads.email).toEqual({ label: 'Mail', section: 'Contact', order: 3, visible: false, required: true })
  })

  it('locked fields can be renamed, sectioned and reordered but never hidden or made optional', () => {
    for (const field of LOCKED_FIELDS.leads) {
      const forms = sanitizeForms({ leads: { [field]: { label: 'X', section: 'S', order: 1, visible: false, required: false } } })
      expect(forms.leads[field]).toEqual({ label: 'X', section: 'S', order: 1 })
      expect(isFieldVisible(forms, 'leads', field)).toBe(true)
      expect(isFieldRequired(forms, 'leads', field, true)).toBe(true)
    }
  })

  it('order 0 and negative orders are kept, garbage orders are dropped', () => {
    expect(sanitizeForms({ deals: { phone: { order: 0 } } }).deals.phone).toEqual({ order: 0 })
    expect(sanitizeForms({ deals: { phone: { order: -4 } } }).deals.phone).toEqual({ order: -4 })
    expect(sanitizeForms({ deals: { phone: { order: '7' } } }).deals.phone).toEqual({ order: 7 })
    for (const order of ['', 'abc', Infinity, NaN, {}]) expect(sanitizeForms({ deals: { phone: { order } } }).deals.phone).toBeUndefined()
    expect(sanitizeForms({ deals: { phone: { order: null } } }).deals.phone).toBeUndefined()
  })

  it('whitespace sections are dropped, long sections capped at 40', () => {
    expect(sanitizeForms({ deals: { phone: { section: '   ' } } }).deals.phone).toBeUndefined()
    expect(sanitizeForms({ deals: { phone: { section: 's'.repeat(500) } } }).deals.phone?.section).toHaveLength(40)
  })

  it('rejects hostile field keys and non-object rules', () => {
    const forms = sanitizeForms(JSON.parse('{"leads": {"__proto__": {"label": "x"}, "constructor": {"label": "y"}, "1bad": {"label": "z"}, "email": "hidden"}}'))
    // 'constructor' matches the key pattern and is stored as a plain own key (harmless, no field uses it).
    expect(Object.keys(forms.leads).filter(key => key !== 'constructor')).toEqual(['config'])
    expect(forms.leads.constructor).toEqual({ label: 'y' })
    expect(Object.getPrototypeOf(forms.leads)).toBe(Object.prototype)
  })

  it('garbage documents give the defaults', () => {
    for (const raw of [null, undefined, [], 'x', { leads: [] }, { leads: null }]) expect(sanitizeForms(raw)).toEqual({ leads: { config: { required: true } }, deals: {}, visits: {}, payments: {}, visitDoneRequires: ['config', 'budgetRange'] })
  })

  it('fieldLabel falls back when the label is empty', () => {
    expect(fieldLabel(sanitizeForms({ leads: { email: { label: '' } } }), 'leads', 'email', 'Email')).toBe('Email')
  })
})

describe('formLayout', () => {
  it('empty input gives no sections', () => {
    expect(formLayout([])).toEqual([])
  })

  it('missing section goes to the default section', () => {
    expect(formLayout([field('a', 1), field('b', 2, 'Profile')]).map(group => group.section)).toEqual([DEFAULT_SECTION, 'Profile'])
  })

  it('sections appear in order of their lowest field, fields sorted within', () => {
    const layout = formLayout([field('z', 30, 'B'), field('y', 5, 'A'), field('x', 10, 'B'), field('w', 1, 'B')])
    expect(layout.map(group => [group.section, group.fields.map(item => item.key)])).toEqual([['B', ['w', 'x', 'z']], ['A', ['y']]])
  })

  it('ties in order break by label, then keep input order', () => {
    const layout = formLayout([field('b', 1, '', 'Beta'), field('a', 1, '', 'Alpha'), field('c2', 1, '', 'Same'), field('c1', 1, '', 'Same')])
    expect(layout[0].fields.map(item => item.key)).toEqual(['a', 'b', 'c2', 'c1'])
  })

  it('is stable: same input gives same output and does not mutate input', () => {
    const input = [field('b', 2), field('a', 1)]
    const copy = JSON.parse(JSON.stringify(input))
    expect(formLayout(input)).toEqual(formLayout([...input]))
    expect(input).toEqual(copy)
  })

  it('a section named like the default merges with unsectioned fields', () => {
    expect(formLayout([field('a', 1), field('b', 2, DEFAULT_SECTION)])).toHaveLength(1)
  })
})

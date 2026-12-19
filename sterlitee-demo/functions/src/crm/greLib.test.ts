import { describe, expect, it } from 'vitest'
import { DEFAULT_GRE, FIELD_DEFS, GRE_LIST_SEEDS, LISTED_FIELDS, fieldLabel, fieldsFor, greItemId, hostsFrom, resolveGreOptions, sanitizeGre } from './greLib'

describe('seeds and defaults', () => {
  it('seeds 13 lists with valid, unique item ids', () => {
    expect(Object.keys(GRE_LIST_SEEDS)).toHaveLength(13)
    for (const [id, list] of Object.entries(GRE_LIST_SEEDS)) {
      expect(id).toMatch(/^c-[a-z0-9]{4,24}$/)
      const ids = list.items.map(greItemId)
      ids.forEach(item => expect(item).toMatch(/^c-[a-z0-9]{4,24}$/))
      expect(new Set(ids).size).toBe(ids.length)
    }
  })
  it('points every listed field at a seeded or mapped list', () => {
    for (const key of LISTED_FIELDS) {
      const ref = DEFAULT_GRE.lists[key]
      if (ref.startsWith('custom:')) expect(GRE_LIST_SEEDS[ref.slice(7)]).toBeTruthy()
    }
  })
  it('is stable under sanitize', () => expect(sanitizeGre(DEFAULT_GRE)).toEqual(DEFAULT_GRE))
})

describe('sanitizeGre', () => {
  it.each([null, undefined, 'x', 5, [], { permissions: 'no', fields: [], lists: 7, texts: null }])('falls back for garbage %#', raw => {
    expect(sanitizeGre(raw)).toEqual(DEFAULT_GRE)
  })
  it('keeps locked fields enabled and required', () => {
    const fields = Object.fromEntries(FIELD_DEFS.map(entry => [entry.key, { enabled: false, required: false }]))
    const result = sanitizeGre({ fields })
    for (const entry of FIELD_DEFS.filter(item => item.locked)) expect(result.fields[entry.key]).toMatchObject({ enabled: true, required: true })
    expect(result.fields.altMobile.enabled).toBe(false)
  })
  it('a disabled field is never required', () => expect(sanitizeGre({ fields: { budget: { enabled: false, required: true } } }).fields.budget).toMatchObject({ enabled: false, required: false }))
  it('clamps labels to 60 characters and falls back when blank', () => {
    const result = sanitizeGre({ fields: { budget: { label: 'x'.repeat(100) }, purpose: { label: '   ' } }, categories: { cp: { label: 'y'.repeat(100), hint: 5 } } })
    expect(result.fields.budget.label).toHaveLength(60)
    expect(result.fields.purpose.label).toBe(DEFAULT_GRE.fields.purpose.label)
    expect(result.categories.cp.label).toHaveLength(60)
    expect(result.categories.cp.hint).toBe(DEFAULT_GRE.categories.cp.hint)
  })
  it('accepts valid list refs and rejects others', () => {
    const result = sanitizeGre({ lists: { budget: 'custom:c-mybudget', source: 'sys:nope', facing: 'sys:cities', purpose: 'custom:BAD', villaType: 'villaTypes' } })
    expect(result.lists.budget).toBe('custom:c-mybudget')
    expect(result.lists.source).toBe(DEFAULT_GRE.lists.source)
    expect(result.lists.facing).toBe('sys:cities')
    expect(result.lists.purpose).toBe(DEFAULT_GRE.lists.purpose)
  })
  it('hostRoles: empty or only the desk role falls back; desk role is dropped', () => {
    expect(sanitizeGre({ hostRoles: [] }).hostRoles).toEqual(['manager', 'executive'])
    expect(sanitizeGre({ hostRoles: ['gre-desk'] }).hostRoles).toEqual(['manager', 'executive'])
    expect(sanitizeGre({ hostRoles: ['sales', 'gre-desk', 'sales', 7] }).hostRoles).toEqual(['sales'])
  })
})

describe('labels and field sets', () => {
  it('uses partner wording for cp until renamed', () => {
    expect(fieldLabel(DEFAULT_GRE, 'name', 'cp')).toBe('Partner name')
    expect(fieldLabel(DEFAULT_GRE, 'name', 'direct')).toBe('Full name')
    expect(fieldLabel(sanitizeGre({ fields: { name: { label: 'Guest' } } }), 'name', 'cp')).toBe('Guest')
  })
  it('lists per category and step, leaving disabled fields out', () => {
    expect(fieldsFor(DEFAULT_GRE, 'cp', 3).map(entry => entry.key)).toEqual(['cpCategory', 'teamSize', 'focus', 'empanelment'])
    const gre = sanitizeGre({ fields: { teamSize: { enabled: false } } })
    expect(fieldsFor(gre, 'cp', 3).map(entry => entry.key)).not.toContain('teamSize')
    expect(fieldsFor(DEFAULT_GRE, 'direct').map(entry => entry.key)).not.toContain('company')
  })
})

describe('resolveGreOptions', () => {
  const lists = {
    budgetRanges: [{ id: 'a', label: 'Below ₹4 Cr', active: true }, { id: 'b', label: 'Hidden', active: false }],
    custom: { 'c-greloan': { items: [{ id: 'c-yes', label: 'Yep', active: true }, { id: 'c-no', label: 'Nope', active: false }] } },
  }
  it('keeps active items only', () => expect(resolveGreOptions(DEFAULT_GRE, lists, []).budget).toEqual(['Below ₹4 Cr']))
  it('uses the saved custom list, the seed when it is missing', () => {
    const options = resolveGreOptions(DEFAULT_GRE, lists, [])
    expect(options.loan).toEqual(['Yep'])
    expect(options.facing).toEqual(GRE_LIST_SEEDS['c-grefacing'].items)
  })
  it('adds Undecided to villa types once', () => {
    expect(resolveGreOptions(DEFAULT_GRE, lists, [{ label: 'Riora' }, { label: 'Avira' }]).villaType).toEqual(['Riora', 'Avira', 'Undecided'])
    expect(resolveGreOptions(DEFAULT_GRE, lists, [{ label: 'undecided' }]).villaType).toEqual(['undecided'])
    expect(resolveGreOptions(DEFAULT_GRE, null, undefined).villaType).toEqual(['Undecided'])
  })
  it('falls back to the default list when a custom id has no list or seed', () => {
    const gre = sanitizeGre({ lists: { facing: 'custom:c-gone' } })
    expect(resolveGreOptions(gre, lists, []).facing).toEqual(GRE_LIST_SEEDS['c-grefacing'].items)
  })
})

describe('hostsFrom', () => {
  const doc = {
    doc: {
      users: [
        { name: 'Zed', email: 'Z@x.com', roleId: 'executive', status: 'Active' },
        { name: 'Amy', email: 'a@x.com', roleId: 'manager', status: 'Invited' },
        { name: 'Off', email: 'o@x.com', roleId: 'executive', status: 'Deactivated' },
        { name: 'Desk', email: 'd@x.com', roleId: 'gre-desk', status: 'Active' },
        { name: 'Gone', email: 'g@x.com', roleId: 'executive', status: 'Active' },
        { name: 'Moved', email: 'm@x.com', roleId: 'executive', status: 'Active' },
      ],
      overrides: { 'm@x.com': { roleId: 'sales' } },
      removed: ['g@x.com'],
    },
  }
  it('returns active or invited users with a matching role, sorted by name', () => {
    expect(hostsFrom(doc, ['manager', 'executive'])).toEqual([{ email: 'a@x.com', name: 'Amy' }, { email: 'z@x.com', name: 'Zed' }])
  })
  it('honours role overrides', () => expect(hostsFrom(doc, ['sales'])).toEqual([{ email: 'm@x.com', name: 'Moved' }]))
  it('empty hostRoles and the desk role give nobody', () => {
    expect(hostsFrom(doc, [])).toEqual([])
    expect(hostsFrom(doc, ['gre-desk'])).toEqual([])
  })
  it('survives garbage', () => {
    expect(hostsFrom(null, ['executive'])).toEqual([])
    expect(hostsFrom({ doc: { users: [null, 5, { name: 'x' }] } }, ['executive'])).toEqual([])
  })
})

describe('sanitizeGre waOptIn', () => {
  it('defaults to shown with the standard label', () => {
    expect(sanitizeGre({}).waOptIn).toEqual({ show: true, label: 'I agree to receive updates about Regal Park on WhatsApp' })
  })
  it('trims, caps at 200 and falls back when empty', () => {
    expect(sanitizeGre({ waOptIn: { show: false, label: `  ${'a'.repeat(250)}  ` } }).waOptIn).toEqual({ show: false, label: 'a'.repeat(200) })
    expect(sanitizeGre({ waOptIn: { show: 'yes', label: '   ' } }).waOptIn.label).toBe(DEFAULT_GRE.waOptIn.label)
  })
})

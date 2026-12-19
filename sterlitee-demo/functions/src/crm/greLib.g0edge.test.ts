import { describe, expect, it } from 'vitest'
import { DEFAULT_GRE, DESK_ROLE_ID, FIELD_DEFS, GRE_CATEGORY_IDS, GRE_PERMISSION_KEYS, LISTED_FIELDS, MAX_GRE_LABEL, hostsFrom, resolveGreOptions, sanitizeGre } from './greLib'

const LOCKED = FIELD_DEFS.filter(entry => entry.locked).map(entry => entry.key)

describe('G0.1 sanitizeGre: junk input', () => {
  it('falls back to DEFAULT_GRE for every non-object root', () => {
    for (const raw of [undefined, null, 0, 42, NaN, '', 'gre', true, [], [1, 2], () => 1, Symbol('x')]) expect(sanitizeGre(raw)).toEqual(DEFAULT_GRE)
  })
  it('falls back per key when a section has the wrong type', () => {
    const out = sanitizeGre({ permissions: 'all', categories: [], fields: null, lists: 7, hostRoles: 'manager', texts: ['x'] })
    expect(out).toEqual(DEFAULT_GRE)
  })
  it('keeps a valid key next to a junk one', () => {
    const out = sanitizeGre({ permissions: { readLeads: true, photos: 'no' }, texts: { consent: 12, doneMessage: 'Welcome' } })
    expect(out.permissions.readLeads).toBe(true)
    expect(out.permissions.photos).toBe(DEFAULT_GRE.permissions.photos)
    expect(out.texts).toEqual({ consent: DEFAULT_GRE.texts.consent, doneMessage: 'Welcome' })
  })
  it('accepts only real booleans for toggles', () => {
    const out = sanitizeGre({ permissions: { readLeads: 'true', readVisits: 1, ownHistory: {}, checkIn: 0, todayList: null } })
    for (const key of GRE_PERMISSION_KEYS) expect(out.permissions[key]).toBe(DEFAULT_GRE.permissions[key])
  })
  it('drops unknown permission keys and returns exactly the 8 known ones', () => {
    const out = sanitizeGre({ permissions: { admin: true, deleteLeads: true, readLeads: true } })
    expect(Object.keys(out.permissions).sort()).toEqual([...GRE_PERMISSION_KEYS].sort())
    expect(out.permissions).not.toHaveProperty('admin')
  })
  it('is idempotent', () => {
    const once = sanitizeGre({ permissions: { readLeads: true }, fields: { budget: { enabled: false } }, hostRoles: ['sales'] })
    expect(sanitizeGre(once)).toEqual(once)
  })
  it('never hands out DEFAULT_GRE references the caller could mutate', () => {
    const out = sanitizeGre(null)
    out.hostRoles.push('intruder')
    out.fields.name.label = 'mutated'
    out.categories.direct.label = 'mutated'
    expect(DEFAULT_GRE.hostRoles).toEqual(['manager', 'executive'])
    expect(DEFAULT_GRE.fields.name.label).toBe('Full name')
    expect(DEFAULT_GRE.categories.direct.label).toBe('Direct Walk-in')
  })
})

describe('G0.1 sanitizeGre: prototype keys', () => {
  it('ignores __proto__ smuggled through JSON (Firestore data is JSON-shaped)', () => {
    const raw = JSON.parse('{"__proto__":{"permissions":{"readLeads":true}},"permissions":{"__proto__":{"readLeads":true,"readVisits":true}},"fields":{"__proto__":{"consent":{"enabled":false}}},"categories":{"__proto__":{"enabled":false}}}')
    const out = sanitizeGre(raw)
    expect(out.permissions.readLeads).toBe(false)
    expect(out.permissions.readVisits).toBe(false)
    expect(out.fields.consent).toMatchObject({ enabled: true, required: true })
    for (const id of GRE_CATEGORY_IDS) expect(out.categories[id].enabled).toBe(true)
    expect(({} as Record<string, unknown>).readLeads).toBeUndefined()
  })
  it('emits no __proto__ / constructor keys in any section', () => {
    const raw = JSON.parse('{"fields":{"constructor":{"enabled":true},"__proto__":{}},"lists":{"constructor":"sys:sources","__proto__":"sys:sources"},"categories":{"constructor":{"enabled":true}}}')
    const out = sanitizeGre(raw)
    for (const section of [out.fields, out.lists, out.categories, out.permissions]) {
      expect(Object.prototype.hasOwnProperty.call(section, 'constructor')).toBe(false)
      expect(Object.prototype.hasOwnProperty.call(section, '__proto__')).toBe(false)
    }
  })
  it('rejects list refs that point at prototype members', () => {
    const out = sanitizeGre({ lists: { budget: 'sys:__proto__', source: 'sys:constructor', profession: 'sys:toString' } })
    expect(out.lists.budget).toBe(DEFAULT_GRE.lists.budget)
    expect(out.lists.source).toBe(DEFAULT_GRE.lists.source)
    expect(out.lists.profession).toBe(DEFAULT_GRE.lists.profession)
  })
})

describe('G0.1 sanitizeGre: categories (ids fixed, labels editable)', () => {
  it('drops unknown categories and keeps exactly direct, cpCustomer, cp', () => {
    const out = sanitizeGre({ categories: { vip: { enabled: true, label: 'VIP' }, direct: { label: 'Walk-in' } } })
    expect(Object.keys(out.categories).sort()).toEqual([...GRE_CATEGORY_IDS].sort())
    expect(out.categories.direct.label).toBe('Walk-in')
  })
  it('lets the admin disable a category', () => {
    expect(sanitizeGre({ categories: { cp: { enabled: false } } }).categories.cp.enabled).toBe(false)
  })
  it('falls back for blank, whitespace-only or non-string labels and hints', () => {
    for (const label of ['', '   ', '\n\t', 7, null, ['x']]) {
      const out = sanitizeGre({ categories: { cpCustomer: { label, hint: label } } })
      expect(out.categories.cpCustomer.label).toBe(DEFAULT_GRE.categories.cpCustomer.label)
      expect(out.categories.cpCustomer.hint).toBe(DEFAULT_GRE.categories.cpCustomer.hint)
    }
  })
  it('clamps category labels at 60 (59/60/61) and hints at 200', () => {
    const at = (n: number) => sanitizeGre({ categories: { direct: { label: 'L'.repeat(n), hint: 'H'.repeat(n * 4) } } }).categories.direct
    expect(at(59).label).toHaveLength(59)
    expect(at(60).label).toHaveLength(60)
    expect(at(61).label).toHaveLength(60)
    expect(at(61).hint).toHaveLength(200)
  })
  it('collapses newlines in a one-line label', () => {
    expect(sanitizeGre({ categories: { direct: { label: ' Walk\n\nin ' } } }).categories.direct.label).toBe('Walk in')
  })
})

describe('G0.1 sanitizeGre: locked fields', () => {
  it('covers category, name, mobile, managedBy and consent', () => expect(LOCKED.sort()).toEqual(['category', 'consent', 'managedBy', 'mobile', 'name']))
  it('cannot be disabled or made optional, whatever the stored values', () => {
    for (const value of [{ enabled: false, required: false }, { enabled: 'no', required: 0 }, { enabled: false }, { required: false }]) {
      const out = sanitizeGre({ fields: Object.fromEntries(LOCKED.map(key => [key, value])) })
      for (const key of LOCKED) expect(out.fields[key]).toMatchObject({ enabled: true, required: true })
    }
  })
  it('still lets the admin rename a locked field', () => {
    expect(sanitizeGre({ fields: { managedBy: { enabled: false, label: 'Host' } } }).fields.managedBy).toEqual({ enabled: true, required: true, label: 'Host' })
  })
  it('a non-locked field can be turned off, made optional or made required', () => {
    expect(sanitizeGre({ fields: { budget: { required: false } } }).fields.budget.required).toBe(false)
    expect(sanitizeGre({ fields: { email: { required: true } } }).fields.email).toMatchObject({ enabled: true, required: true })
    expect(sanitizeGre({ fields: { email: { enabled: false, required: true } } }).fields.email).toMatchObject({ enabled: false, required: false })
  })
  it('blank field labels fall back; long ones clamp to MAX_GRE_LABEL', () => {
    expect(sanitizeGre({ fields: { name: { label: '   ' } } }).fields.name.label).toBe('Full name')
    expect(sanitizeGre({ fields: { remarks: { label: '' } } }).fields.remarks.label).toBe('Remarks')
    expect(sanitizeGre({ fields: { remarks: { label: 'R'.repeat(200) } } }).fields.remarks.label).toHaveLength(MAX_GRE_LABEL)
  })
  it('ignores unknown field keys', () => {
    const out = sanitizeGre({ fields: { exec: { enabled: true }, execEmail: { enabled: true } } })
    expect(Object.keys(out.fields).sort()).toEqual(FIELD_DEFS.map(entry => entry.key).sort())
  })
})

describe('G0.1 sanitizeGre: lists, hostRoles, texts', () => {
  it('accepts the documented ref shapes', () => {
    const out = sanitizeGre({ lists: { budget: 'sys:budgetRanges', villaType: 'villaTypes', profession: 'custom:c-greprofession', facing: 'custom:c-abcd', focus: 'custom:c-' + 'a'.repeat(24) } })
    expect(out.lists).toMatchObject({ budget: 'sys:budgetRanges', villaType: 'villaTypes', profession: 'custom:c-greprofession', facing: 'custom:c-abcd', focus: 'custom:c-' + 'a'.repeat(24) })
  })
  it('rejects malformed refs on both sides of the id length limits', () => {
    for (const ref of ['custom:c-abc', 'custom:c-' + 'a'.repeat(25), 'custom:c-UPPER', 'custom:c-a b c', 'sys:villaTypes', 'sys:', 'villatypes', 'custom:greprofession', ' sys:sources', 7, null]) {
      expect(sanitizeGre({ lists: { profession: ref } }).lists.profession).toBe(DEFAULT_GRE.lists.profession)
    }
  })
  it('keeps exactly the listed fields', () => expect(Object.keys(sanitizeGre({ lists: { name: 'sys:sources' } }).lists).sort()).toEqual([...LISTED_FIELDS].sort()))
  it('hostRoles: trims, dedupes, drops non-strings and the desk role (also padded), caps at 30', () => {
    expect(sanitizeGre({ hostRoles: [' sales ', 'sales', 3, null, ` ${DESK_ROLE_ID} `, 'manager'] }).hostRoles).toEqual(['sales', 'manager'])
    expect(sanitizeGre({ hostRoles: Array.from({ length: 40 }, (_, index) => `r${index}`) }).hostRoles).toHaveLength(30)
    expect(sanitizeGre({ hostRoles: ['   ', ''] }).hostRoles).toEqual(['manager', 'executive'])
  })
  it('texts: blank falls back, long text clamps (consent 2000, doneMessage 300)', () => {
    const out = sanitizeGre({ texts: { consent: 'c'.repeat(2500), doneMessage: 'd'.repeat(301) } })
    expect(out.texts.consent).toHaveLength(2000)
    expect(out.texts.doneMessage).toHaveLength(300)
    expect(sanitizeGre({ texts: { consent: '  ', doneMessage: '' } }).texts).toEqual(DEFAULT_GRE.texts)
  })
})

describe('G0.1 resolveGreOptions edges', () => {
  it('survives null / junk lists and still serves seeds and the villa fallback', () => {
    for (const lists of [null, undefined, 'x', [], { custom: null }]) {
      const out = resolveGreOptions(DEFAULT_GRE, lists as never, null)
      expect(out.profession).toContain('Doctor')
      expect(out.villaType).toEqual(['Undecided'])
      expect(out.budget).toEqual([])
    }
  })
  it('drops inactive, blank, non-string and case-duplicate items', () => {
    const out = resolveGreOptions(DEFAULT_GRE, { budgetRanges: [{ label: 'Below ₹4 Cr' }, { label: 'below ₹4 cr' }, { label: '₹6 Cr +', active: false }, { label: '  ' }, { label: 5 }, null, 'x'] as never }, [])
    expect(out.budget).toEqual(['Below ₹4 Cr'])
  })
  it('a saved custom list replaces its seed even when it ends up empty', () => {
    expect(resolveGreOptions(DEFAULT_GRE, { custom: { 'c-greloan': { items: [{ label: 'Yes', active: false }] } } }, []).loan).toEqual([])
  })
})

describe('G0.1 hostsFrom edges', () => {
  const access = (users: unknown[], extra: Record<string, unknown> = {}) => ({ doc: { users, ...extra } })
  const user = (name: string, email: string, roleId = 'executive', status = 'Active') => ({ name, email, roleId, status })

  it('never returns a gre-desk user, by role or by override, even when hostRoles names the desk role', () => {
    const doc = access([user('Desk', 'd@x.com', DESK_ROLE_ID), user('Turned', 't@x.com')], { overrides: { 't@x.com': { roleId: DESK_ROLE_ID } } })
    expect(hostsFrom(doc, ['executive', DESK_ROLE_ID])).toEqual([])
  })
  it('excludes inactive users and honours a status override in both directions', () => {
    const doc = access([user('Off', 'o@x.com', 'executive', 'Deactivated'), user('Back', 'b@x.com', 'executive', 'Deactivated'), user('Paused', 'p@x.com')], {
      overrides: { 'b@x.com': { status: 'Active' }, 'p@x.com': { status: 'Deactivated' } },
    })
    expect(hostsFrom(doc, ['executive'])).toEqual([{ email: 'b@x.com', name: 'Back' }])
  })
  it('matches removed and override emails case-insensitively and returns lowercase emails', () => {
    const doc = access([user('Gone', 'Gone@X.com'), user('Mixed', 'MiXed@X.com', 'sales')], { removed: [' GONE@x.COM '], overrides: { 'mixed@x.com': { roleId: 'executive' } } })
    expect(hostsFrom(doc, ['executive'])).toEqual([{ email: 'mixed@x.com', name: 'Mixed' }])
  })
  it('skips users with no name, no email, a non-string role, or a duplicate email', () => {
    const doc = access([user('', 'a@x.com'), user('NoMail', ''), { name: 'Num', email: 'n@x.com', roleId: 7, status: 'Active' }, user('First', 'dup@x.com'), user('Second', 'DUP@x.com'), 'junk', null])
    expect(hostsFrom(doc, ['executive'])).toEqual([{ email: 'dup@x.com', name: 'First' }])
  })
  it('a blank override does not wipe the stored role or status', () => {
    const doc = access([user('Kept', 'k@x.com')], { overrides: { 'k@x.com': { roleId: '', status: '' } } })
    expect(hostsFrom(doc, ['executive'])).toEqual([{ email: 'k@x.com', name: 'Kept' }])
  })
  it('status must be exactly Active or Invited', () => {
    expect(hostsFrom(access([user('Low', 'l@x.com', 'executive', 'active'), user('Inv', 'i@x.com', 'executive', 'Invited')]), ['executive'])).toEqual([{ email: 'i@x.com', name: 'Inv' }])
  })
  it('sorts by name and does not crash on prototype-ish emails', () => {
    const doc = access([user('Zara', 'z@x.com'), user('Anil', 'a@x.com'), user('Proto', '__proto__'), user('Ctor', 'constructor')])
    const names = hostsFrom(doc, ['executive']).map(host => host.name)
    expect(names.indexOf('Anil')).toBeLessThan(names.indexOf('Zara'))
  })
  it('returns nobody for a missing doc wrapper or empty hostRoles', () => {
    expect(hostsFrom({ users: [user('A', 'a@x.com')] }, ['executive'])).toEqual([])
    expect(hostsFrom(access([user('A', 'a@x.com')]), [])).toEqual([])
    expect(hostsFrom(access([user('A', 'a@x.com')], { users: 'x' }), ['executive'])).toEqual([])
  })
})

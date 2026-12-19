import { describe, expect, it } from 'vitest'
import { freshDefaultLists } from './listsLib'
import { DEFAULT_FIELD_DEFS, activeListItems, editableDefs, protectBuiltIns, sanitizeFieldDefs as sanitizeWithTags, validateValues, visibleDefs, type FieldDef } from './customFieldsLib'

// The built-in tag fields are always present (tags.oa3.test.ts); these suites look at the rest.
const sanitizeFieldDefs = (raw: unknown) => sanitizeWithTags(raw).filter(def => !(def.id === 'tags' && def.builtIn))

const def = (over: Partial<FieldDef> & { id: string }): FieldDef => ({
  entity: 'leads', label: over.id, type: 'text', required: false, order: 0, section: '', viewRoles: [], editRoles: [], showInList: false, filterable: false, active: true, ...over,
})
const lists = { funding: ['Self', 'Loan'] }

describe('sanitizeFieldDefs', () => {
  it.each([undefined, null, 'x', 5, {}])('%p gives the seeded defaults', raw => expect(sanitizeFieldDefs(raw)).toEqual(DEFAULT_FIELD_DEFS))
  it('an empty array is kept empty (admin removed the seeds)', () => expect(sanitizeFieldDefs([])).toEqual([]))
  it('seeds are the three lead profile fields and are not built-in', () => {
    expect(DEFAULT_FIELD_DEFS.map(item => item.id)).toEqual(['fundingSource', 'purchaseTimeline', 'decisionMakers'])
    expect(DEFAULT_FIELD_DEFS.some(item => item.builtIn)).toBe(false)
  })
  it('drops unknown type, bad id, missing label, bad entity and list fields without list', () => {
    const bad = [def({ id: 'a', type: 'bogus' as never }), def({ id: 'Bad Id' }), def({ id: 'b', label: ' ' }), def({ id: 'c', entity: 'X!' }), def({ id: 'd', type: 'select' })]
    expect(sanitizeFieldDefs(bad)).toEqual([])
  })
  it('accepts a new entity id (extensible) and clips strings', () => {
    const [out] = sanitizeFieldDefs([def({ id: 'a', entity: 'agents', label: 'x'.repeat(100), section: 'y'.repeat(100) })])
    expect([out.entity, out.label.length, out.section.length]).toEqual(['agents', 60, 40])
  })
  it('keeps the first of duplicate entity+id, allows the same id on another entity', () => {
    const out = sanitizeFieldDefs([def({ id: 'a', label: 'one' }), def({ id: 'a', label: 'two' }), def({ id: 'a', entity: 'deals' })])
    expect(out.map(item => item.label)).toEqual(['one', 'a'])
  })
  it('normalises roles, order and flags; file fields are never filterable', () => {
    const [out] = sanitizeFieldDefs([{ ...def({ id: 'f', type: 'file' }), viewRoles: ['admin', 'admin', 'bad role', 5], order: '3.4', filterable: true, active: 'no' }])
    expect([out.viewRoles, out.order, out.filterable, out.active]).toEqual([['admin'], 3, false, true])
  })
  it('returns a copy of the defaults, not the shared array', () => {
    const out = sanitizeFieldDefs(undefined)
    out[0].viewRoles.push('x')
    expect(DEFAULT_FIELD_DEFS[0].viewRoles).toEqual([])
  })
})

describe('protectBuiltIns', () => {
  const builtIn = def({ id: 'gst', builtIn: true })
  it('re-adds a dropped built-in and keeps its identity when edited', () => {
    expect(protectBuiltIns([], [builtIn])).toEqual([builtIn])
    const out = protectBuiltIns([def({ id: 'gst', type: 'number', label: 'GST no', active: false })], [builtIn])
    expect(out[0]).toMatchObject({ type: 'text', label: 'GST no', active: false, builtIn: true })
  })
  it('the type (and list) of any saved field is fixed, built-in or not', () => {
    const out = protectBuiltIns([def({ id: 'x', type: 'number' }), def({ id: 's', type: 'text' })], [def({ id: 'x' }), def({ id: 's', type: 'select', listId: 'c-abcd' })])
    expect(out.map(item => [item.type, item.listId])).toEqual([['text', undefined], ['select', 'c-abcd']])
  })
  it('a field not in previous cannot claim builtIn, and keeps its list', () => {
    const [out] = protectBuiltIns([def({ id: 'n', builtIn: true, type: 'select', listId: 'c-abcd' })], [])
    expect(out.builtIn).toBeUndefined()
    expect(out.listId).toBe('c-abcd')
  })
  it('leaves ordinary fields alone', () => expect(protectBuiltIns([], [def({ id: 'x' })])).toEqual([]))
})

describe('visibleDefs / editableDefs', () => {
  const defs = [def({ id: 'b', order: 2 }), def({ id: 'a', order: 1 }), def({ id: 'off', active: false }), def({ id: 'deal', entity: 'deals' }), def({ id: 'mgr', viewRoles: ['manager'] }), def({ id: 'ro', editRoles: ['manager'] })]
  it('filters entity and inactive, orders by order', () => expect(visibleDefs(defs, 'leads', 'manager').map(item => item.id)).toEqual(['mgr', 'ro', 'a', 'b']))
  it('a role without view access does not see the field', () => expect(visibleDefs(defs, 'leads', 'executive').map(item => item.id)).toEqual(['ro', 'a', 'b']))
  it('admin sees and edits everything active; null role (server) too', () => {
    expect(visibleDefs(defs, 'leads', 'admin')).toHaveLength(4)
    expect(editableDefs(defs, 'leads', null)).toHaveLength(4)
  })
  it('edit roles narrow the editable set', () => expect(editableDefs(defs, 'leads', 'executive').map(item => item.id)).toEqual(['a', 'b']))
})

describe('validateValues', () => {
  const run = (d: FieldDef, value: unknown, role: string | null = 'admin') => validateValues([d], { [d.id]: value }, role, { lists })
  it('text is trimmed and length-limited', () => {
    expect(run(def({ id: 't' }), '  hi ').values.t).toBe('hi')
    expect(run(def({ id: 't' }), 'x'.repeat(501)).ok).toBe(false)
    expect(run(def({ id: 't' }), 5).ok).toBe(false)
  })
  it('number coerces numeric strings and rejects junk', () => {
    expect(run(def({ id: 'n', type: 'number' }), '12.5').values.n).toBe(12.5)
    expect(run(def({ id: 'n', type: 'number' }), 'abc').ok).toBe(false)
    expect(run(def({ id: 'n', type: 'number' }), Infinity).ok).toBe(false)
    expect(run(def({ id: 'n', type: 'number' }), 0).values.n).toBe(0)
  })
  it('date must be a real calendar date', () => {
    expect(run(def({ id: 'd', type: 'date' }), '2026-02-28').ok).toBe(true)
    expect(run(def({ id: 'd', type: 'date' }), '2026-02-30').ok).toBe(false)
    expect(run(def({ id: 'd', type: 'date' }), '28/02/2026').ok).toBe(false)
  })
  it('select must be an item of the list; a removed item is refused; an unknown list is refused', () => {
    const select = def({ id: 's', type: 'select', listId: 'funding' })
    expect(run(select, 'Loan').values.s).toBe('Loan')
    expect(run(select, 'Cash').ok).toBe(false)
    expect(run(def({ id: 's', type: 'select', listId: 'gone' }), 'Loan').ok).toBe(false)
  })
  it('multiselect dedupes and checks every item', () => {
    const multi = def({ id: 'm', type: 'multiselect', listId: 'funding' })
    expect(run(multi, ['Self', 'Self']).values.m).toEqual(['Self'])
    expect(run(multi, ['Self', 'Cash']).ok).toBe(false)
    expect(run(multi, 'Self').ok).toBe(false)
  })
  it('checkbox accepts booleans and "true"/"false"', () => {
    const box = def({ id: 'c', type: 'checkbox' })
    expect(run(box, true).values.c).toBe(true)
    expect(run(box, 'false').values.c).toBe(false)
    expect(run(box, 'maybe').ok).toBe(false)
  })
  it('required checkbox must be ticked', () => {
    const box = def({ id: 'c', type: 'checkbox', required: true })
    expect(run(box, false).ok).toBe(false)
    expect(run(box, true).ok).toBe(true)
  })
  it('file must be a custom/ storage path without ..', () => {
    const file = def({ id: 'f', type: 'file' })
    expect(run(file, 'custom/leads/L1/f/a.pdf').ok).toBe(true)
    expect(run(file, 'custom/../secret').ok).toBe(false)
    expect(run(file, 'other/a.pdf').ok).toBe(false)
  })
  it.each([undefined, null, '', []])('empty %p fails a required field and is fine otherwise', empty => {
    expect(run(def({ id: 't', required: true }), empty).ok).toBe(false)
    expect(run(def({ id: 't' }), empty).ok).toBe(true)
  })
  it('a sent empty value clears (null); an absent key is untouched in partial mode and required in full mode', () => {
    expect(run(def({ id: 't' }), '').values).toEqual({ t: null })
    expect(validateValues([def({ id: 't', required: true })], {}, 'admin', { partial: true }).ok).toBe(true)
    expect(validateValues([def({ id: 't', required: true })], {}, 'admin').ok).toBe(false)
  })
  it('a role that cannot edit gets no value through and no required error', () => {
    const locked = def({ id: 't', required: true, editRoles: ['manager'] })
    expect(run(locked, 'x', 'executive')).toEqual({ ok: true, values: {}, errors: {} })
    expect(run(locked, 'x', 'manager').values.t).toBe('x')
  })
  it('a role without view access is skipped', () => expect(run(def({ id: 't', viewRoles: ['manager'] }), 'x', 'executive').values).toEqual({}))
  it('inactive fields and unknown keys are ignored; non-object input is treated as empty', () => {
    expect(validateValues([def({ id: 't', active: false, required: true })], { t: 'x', zzz: 1 }, 'admin').values).toEqual({})
    expect(validateValues([def({ id: 't' })], 'junk', 'admin')).toEqual({ ok: true, values: {}, errors: {} })
  })
  it('collects every error with a readable message', () => {
    const out = validateValues([def({ id: 'a', label: 'Budget', type: 'number' }), def({ id: 'b', label: 'Name', required: true })], { a: 'x' }, 'admin')
    expect(out.errors).toEqual({ a: 'Budget: Must be a number', b: 'Name is required' })
  })
})

describe('activeListItems', () => {
  it('maps built-in names and custom ids to active item ids', () => {
    const lists = freshDefaultLists()
    lists.sources[0].active = false
    const out = activeListItems(lists)
    expect(out.sources).toEqual(lists.sources.filter(item => item.active).map(item => item.id))
    expect(out.sources).not.toContain(lists.sources[0].id)
    expect(out.custom).toBeUndefined()
    expect(out['c-fundingsources']?.length).toBeGreaterThan(0)
  })
  it('seeded select fields point at lists that exist by default', () => {
    const out = activeListItems(freshDefaultLists())
    for (const def of DEFAULT_FIELD_DEFS.filter(item => item.listId)) expect(out[def.listId!]).toBeDefined()
  })
})

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MAX_CUSTOM_KEYS, MAX_FIELDS, TAG_LISTS, fieldDefsError, protectBuiltIns, sanitizeFieldDefs, validateValues, type FieldDef } from '../../functions/src/crm/customFieldsLib'
import { CUSTOM_ID, sanitizeLists } from '../../functions/src/crm/listsLib'
import { tagChanges } from './bulkActions'
import { MULTI_FILTER_SEPARATOR, customFilterDefs, matchesCustomFilters } from './columns'
import { TagChips } from './TagChips'
import { LEADS_STORE } from '../data/records'
import { planChanges } from '../data/crmCollections'

const TAG_ENTITIES = Object.keys(TAG_LISTS)
const field = (extra: Partial<FieldDef>): FieldDef => ({ id: 'f1', entity: 'vendors', label: 'F1', type: 'text', required: false, order: 10, section: '', viewRoles: [], editRoles: [], showInList: false, filterable: false, active: true, ...extra })
// Ordinary admin fields spread over entities that have no tag field, so the per-entity cap never bites.
const ordinary = (count: number, entities = ['vendors', 'employees', 'visits', 'payments', 'tasks']): FieldDef[] =>
  Array.from({ length: count }, (_, index) => field({ id: `f${index}`, entity: entities[index % entities.length], label: `Field ${index}`, order: index }))
const tagsOf = (defs: FieldDef[], entity: string) => defs.filter(def => def.entity === entity && def.id === 'tags')
const adminIds = (defs: FieldDef[]) => defs.filter(def => def.id !== 'tags').map(def => `${def.entity}/${def.id}`)

describe('E1.2 tag fields vs the field cap (live-like saved doc)', () => {
  it('adds the 4 tag fields when the admin set leaves exactly room for them (MAX_FIELDS - 4)', () => {
    const saved = ordinary(MAX_FIELDS - 4)
    const defs = sanitizeFieldDefs(saved)
    expect(defs).toHaveLength(MAX_FIELDS)
    expect(adminIds(defs)).toEqual(adminIds(saved))
    for (const entity of TAG_ENTITIES) expect(tagsOf(defs, entity)).toHaveLength(1)
  })

  it('does not drop an admin field to make room for the tag fields (MAX_FIELDS - 3 saved)', () => {
    const saved = ordinary(MAX_FIELDS - 3)
    const defs = sanitizeFieldDefs(saved)
    for (const entity of TAG_ENTITIES) expect(tagsOf(defs, entity)).toHaveLength(1)
    expect(adminIds(defs)).toEqual(adminIds(saved)) // data loss if the newest admin field disappears
  })

  it('does not drop admin fields when the saved doc is already at MAX_FIELDS', () => {
    const saved = ordinary(MAX_FIELDS)
    const defs = sanitizeFieldDefs(saved)
    for (const entity of TAG_ENTITIES) expect(tagsOf(defs, entity)).toHaveLength(1)
    expect(adminIds(defs)).toEqual(adminIds(saved))
  })

  it('a doc that already holds the 4 tag fields and MAX_FIELDS - 4 others is stable and loses nothing', () => {
    const once = sanitizeFieldDefs(ordinary(MAX_FIELDS - 4))
    const twice = sanitizeFieldDefs(once)
    expect(twice).toEqual(once)
  })

  it('a lead entity one below the per-entity cap still saves once the tag field is added', () => {
    const saved = Array.from({ length: MAX_CUSTOM_KEYS - 1 }, (_, index) => field({ id: `l${index}`, entity: 'leads', label: `L${index}` }))
    const defs = sanitizeFieldDefs(saved)
    expect(defs.filter(def => def.entity === 'leads')).toHaveLength(MAX_CUSTOM_KEYS)
    expect(fieldDefsError(defs)).toBeNull()
  })

  it('a lead entity already at the per-entity cap: tags added, no lead field lost, and the result can still be saved', () => {
    const saved = Array.from({ length: MAX_CUSTOM_KEYS }, (_, index) => field({ id: `l${index}`, entity: 'leads', label: `L${index}` }))
    const defs = sanitizeFieldDefs(saved)
    expect(tagsOf(defs, 'leads')).toHaveLength(1)
    expect(adminIds(defs)).toEqual(adminIds(saved))
    // The admin save path rejects >MAX_CUSTOM_KEYS per entity; the sanitiser must not hand back a set the admin can never save.
    expect(fieldDefsError(defs)).toBeNull()
  })
})

describe('E1.2 admin-saved tags field', () => {
  const base = (entity = 'leads') => tagsOf(sanitizeFieldDefs([]), entity)[0]

  it('every tag entity points at its own list, never another entity list', () => {
    const defs = sanitizeFieldDefs([])
    for (const [entity, listId] of Object.entries(TAG_LISTS)) expect(tagsOf(defs, entity)).toEqual([expect.objectContaining({ listId, type: 'multiselect', builtIn: true, showInList: true, filterable: true })])
    expect(new Set(Object.values(TAG_LISTS)).size).toBe(4)
  })

  it('type changed to text is forced back to multiselect on its list', () => {
    for (const entity of TAG_ENTITIES) expect(tagsOf(sanitizeFieldDefs([{ ...base(entity), type: 'text', listId: undefined }]), entity)[0]).toMatchObject({ type: 'multiselect', listId: TAG_LISTS[entity] })
  })

  it('list changed to another entity tag list or a custom list is reset to its own', () => {
    expect(tagsOf(sanitizeFieldDefs([{ ...base('units'), listId: 'leadTags' }]), 'units')[0].listId).toBe('unitTags')
    expect(tagsOf(sanitizeFieldDefs([{ ...base('deals'), listId: 'c-other1' }]), 'deals')[0].listId).toBe('dealTags')
  })

  it('an invalid saved listId does not throw away the admin label and order', () => {
    const defs = sanitizeFieldDefs([{ ...base(), label: 'Labels', order: 3, listId: '' }])
    expect(tagsOf(defs, 'leads')).toHaveLength(1)
    expect(tagsOf(defs, 'leads')[0]).toMatchObject({ label: 'Labels', order: 3, listId: 'leadTags' })
  })

  it('type saved as file is coerced and keeps filterable as the admin saved it', () => {
    const defs = sanitizeFieldDefs([{ ...base(), type: 'file', filterable: true }])
    expect(tagsOf(defs, 'leads')[0]).toMatchObject({ type: 'multiselect', filterable: true })
  })

  it('hidden stays hidden and present', () => {
    const defs = sanitizeFieldDefs([{ ...base(), active: false }])
    expect(tagsOf(defs, 'leads')).toEqual([expect.objectContaining({ active: false, builtIn: true })])
    expect(customFilterDefs(defs, 'leads', 'admin').map(def => def.id)).not.toContain('tags')
  })

  it('relabelled with HTML keeps the text as data (escaping is the renderer job) and clips it', () => {
    const html = '<img src=x onerror=alert(1)>'
    expect(tagsOf(sanitizeFieldDefs([{ ...base(), label: html }]), 'leads')[0].label).toBe(html)
    expect(tagsOf(sanitizeFieldDefs([{ ...base(), label: 'x'.repeat(200) }]), 'leads')[0].label).toHaveLength(60)
  })

  it('an empty label falls back to a usable tags field', () => {
    expect(tagsOf(sanitizeFieldDefs([{ ...base(), label: '   ' }]), 'leads')).toEqual([expect.objectContaining({ label: 'Tags' })])
  })

  it('duplicate tags field ids keep only the first', () => {
    const defs = sanitizeFieldDefs([{ ...base(), label: 'First' }, { ...base(), label: 'Second' }, { ...base(), label: 'Third', entity: 'leads' }])
    expect(tagsOf(defs, 'leads')).toEqual([expect.objectContaining({ label: 'First' })])
  })

  it('an admin custom field with id tags on a tag entity is taken over as the built-in', () => {
    const defs = sanitizeFieldDefs([field({ id: 'tags', entity: 'customers', label: 'My tags', type: 'select', listId: 'sources' })])
    expect(tagsOf(defs, 'customers')).toEqual([expect.objectContaining({ label: 'My tags', type: 'multiselect', listId: 'customerTags', builtIn: true })])
  })

  it('an admin custom field with id tags on a non-tag entity is left alone', () => {
    const defs = sanitizeFieldDefs([field({ id: 'tags', entity: 'vendors', label: 'Vendor tags', type: 'text' })])
    expect(tagsOf(defs, 'vendors')).toEqual([expect.not.objectContaining({ builtIn: true })])
    expect(tagsOf(defs, 'vendors')[0].type).toBe('text')
  })

  it('protectBuiltIns: relabel, hide, reorder are kept; a drop or a retype is undone', () => {
    const previous = sanitizeFieldDefs([])
    const edited = previous.map(def => (def.id === 'tags' && def.entity === 'leads' ? { ...def, label: 'Labels', active: false, order: 1 } : def))
    expect(tagsOf(protectBuiltIns(edited, previous), 'leads')[0]).toMatchObject({ label: 'Labels', active: false, order: 1, builtIn: true })
    const retyped = previous.map(def => (def.id === 'tags' ? { ...def, type: 'text' as const, listId: 'sources' } : def))
    for (const entity of TAG_ENTITIES) expect(tagsOf(protectBuiltIns(retyped, previous), entity)[0]).toMatchObject({ type: 'multiselect', listId: TAG_LISTS[entity] })
    const dropped = previous.filter(def => def.id !== 'tags')
    for (const entity of TAG_ENTITIES) expect(tagsOf(protectBuiltIns(dropped, previous), entity)).toHaveLength(1)
  })
})

describe('E1.2 tag filter values ("has any of")', () => {
  const defs = customFilterDefs(sanitizeFieldDefs([]), 'leads', 'admin')
  const row = (custom: unknown) => ({ id: 'a', custom })

  it('an empty selection matches every row, tagged or not', () => {
    for (const value of ['', MULTI_FILTER_SEPARATOR, MULTI_FILTER_SEPARATOR.repeat(3)]) {
      expect(matchesCustomFilters(row({ tags: ['x'] }), defs, { tags: value })).toBe(true)
      expect(matchesCustomFilters(row(undefined), defs, { tags: value })).toBe(true)
    }
  })

  it('any one of several picked ids is enough; empty segments are ignored', () => {
    expect(matchesCustomFilters(row({ tags: ['b'] }), defs, { tags: 'a||b|' })).toBe(true)
  })

  it('unknown ids match nothing; mixed with a known one still matches', () => {
    expect(matchesCustomFilters(row({ tags: ['x'] }), defs, { tags: 'c-nope1' })).toBe(false)
    expect(matchesCustomFilters(row({ tags: ['x'] }), defs, { tags: 'c-nope1|x' })).toBe(true)
  })

  it('a tags value that is a string is not substring-matched', () => {
    expect(matchesCustomFilters(row({ tags: 'xyz' }), defs, { tags: 'y' })).toBe(false)
    expect(matchesCustomFilters(row({ tags: 'x' }), defs, { tags: 'x' })).toBe(false)
  })

  it('a custom map that is missing, null, an array or a string does not crash and does not match', () => {
    for (const custom of [undefined, null, ['x'], 'x', 5]) expect(matchesCustomFilters(row(custom), defs, { tags: 'x' })).toBe(false)
  })

  it('the separator cannot occur inside a valid tag id, so splitting is safe', () => {
    expect(CUSTOM_ID.test('c-ab|cd')).toBe(false)
    expect(sanitizeLists({ leadTags: [{ id: 'c-ab|cd', label: 'Bad', active: true }, { id: 'c-good1', label: 'Good', active: true }] }).leadTags.map(item => item.id)).toEqual(['c-good1'])
    // A legacy id that does hold the separator is split, so it cannot be filtered on.
    expect(matchesCustomFilters(row({ tags: ['a|b'] }), defs, { tags: 'a|b' })).toBe(false)
  })
})

describe('E1.2 tagChanges edges', () => {
  const lead = (custom?: unknown, extra: Record<string, unknown> = {}) => ({ id: 'L1', name: 'A', ...(custom === undefined ? {} : { custom }), ...extra })

  it('add and remove of the same id: remove wins', () => {
    expect(tagChanges([lead({ tags: ['a', 'b'] })], ['a'], ['a'])).toEqual([{ id: 'L1', changes: { custom: { tags: ['b'] } } }])
    expect(tagChanges([lead({ tags: ['b'] })], ['a'], ['a'])).toEqual([])
  })

  it('adding an id already present or removing an absent one writes nothing', () => {
    expect(tagChanges([lead({ tags: ['a'] })], ['a'], [])).toEqual([])
    expect(tagChanges([lead({ tags: ['a'] })], [], ['z'])).toEqual([])
    expect(tagChanges([lead({ tags: ['a'] })], [], [])).toEqual([])
  })

  it('rows with no custom map, or a non-object one, start from no tags', () => {
    for (const custom of [undefined, null, 'x', ['a']]) expect(tagChanges([lead(custom)], ['a'], [])).toEqual([{ id: 'L1', changes: { custom: { tags: ['a'] } } }])
    expect(tagChanges([lead(undefined)], [], ['a'])).toEqual([])
  })

  it('a custom.tags that is not an array is treated as empty; non-string entries are dropped', () => {
    for (const tags of ['a', { a: 1 }, null, 7]) expect(tagChanges([lead({ tags })], ['b'], [])[0].changes.custom.tags).toEqual(['b'])
    expect(tagChanges([lead({ tags: [1, 'a', null] })], ['b'], [])[0].changes.custom.tags).toEqual(['a', 'b'])
  })

  it('keeps the existing order and appends new ids once', () => {
    expect(tagChanges([lead({ tags: ['c', 'a', 'b'] })], ['d', 'a', 'd'], [])[0].changes.custom.tags).toEqual(['c', 'a', 'b', 'd'])
  })

  it('never produces more than 50 tags (the value cap of validateValues and the record store)', () => {
    const fifty = Array.from({ length: 50 }, (_, index) => `c-tag${String(index).padStart(4, '0')}`)
    const result = tagChanges([lead({ tags: fifty })], ['c-extra01'], [])
    const written = result.length ? (result[0].changes.custom.tags as string[]) : fifty
    expect(written.length).toBeLessThanOrEqual(50)
  })

  it('does not mutate the input rows or arrays', () => {
    const rows = [lead({ tags: ['a'], other: 1 }), lead(undefined, { id: 'L2' })]
    const snapshot = structuredClone(rows)
    const add = ['b']
    const remove = ['a']
    tagChanges(rows, add, remove)
    expect(rows).toEqual(snapshot)
    expect(add).toEqual(['b'])
    expect(remove).toEqual(['a'])
  })

  it('numeric row ids come back as strings', () => {
    expect(tagChanges([{ id: 7 }], ['a'], [])[0].id).toBe('7')
  })
})

describe('E1.2 tagChanges through planChanges', () => {
  const remote = (custom: Record<string, unknown>) => LEADS_STORE.fromRemote({ added: [{ id: 'L1', name: 'A', phone: '1', firstSource: 'google', landingPage: '/lp', custom }] })
  const rowsOf = (doc: ReturnType<typeof remote>) => LEADS_STORE.merge(doc) as unknown as Record<string, unknown>[]
  const apply = (before: ReturnType<typeof remote>, rows: Record<string, unknown>[], add: string[], remove: string[]) =>
    tagChanges(rows, add, remove).reduce((doc, change) => LEADS_STORE.patch(doc, change.id, change.changes), before)

  it('writes only custom.tags: no other custom key and no server-only field', () => {
    const before = remote({ fundingSource: 'self', tags: ['c-aaaa1'] })
    const after = apply(before, rowsOf(before), ['c-bbbb1'], [])
    const plan = planChanges('leads', before, after, null)
    expect(plan.creates).toEqual([])
    expect(plan.updates).toEqual([{ docId: 'L1', fields: { 'custom.tags': ['c-aaaa1', 'c-bbbb1'] } }])
  })

  it('removing the last tag writes an empty tags array and nothing else', () => {
    const before = remote({ fundingSource: 'self', tags: ['c-aaaa1'] })
    const plan = planChanges('leads', before, apply(before, rowsOf(before), [], ['c-aaaa1']), null)
    expect(plan.updates).toEqual([{ docId: 'L1', fields: { 'custom.tags': [] } }])
  })

  it('rows read before another editor changed a different custom key do not write that key back', () => {
    const stale = remote({ fundingSource: 'old', tags: [] })
    const before = remote({ fundingSource: 'new', tags: [] })
    const plan = planChanges('leads', before, apply(before, rowsOf(stale), ['c-aaaa1'], []), null)
    expect(plan.updates).toEqual([{ docId: 'L1', fields: { 'custom.tags': ['c-aaaa1'] } }])
  })

  it('adding a 51st tag is not silently dropped by the record store', () => {
    const fifty = Array.from({ length: 50 }, (_, index) => `c-tag${String(index).padStart(4, '0')}`)
    const before = remote({ tags: fifty })
    const after = apply(before, rowsOf(before), ['c-extra01'], [])
    const [row] = rowsOf(after)
    // Either the bulk action refuses/caps, or the store keeps the tags: losing all 50 existing tags is data loss.
    expect((row.custom as Record<string, unknown>).tags).toEqual(expect.arrayContaining(fifty))
  })

  it('validateValues rejects more than 50 tags (the cap tagChanges must respect)', () => {
    const lists = { leadTags: Array.from({ length: 51 }, (_, index) => `t${index}`) }
    const defs = sanitizeFieldDefs([]).filter(def => def.entity === 'leads')
    expect(validateValues(defs, { tags: lists.leadTags }, 'admin', { lists }).ok).toBe(false)
    expect(validateValues(defs, { tags: lists.leadTags.slice(0, 50) }, 'admin', { lists }).ok).toBe(true)
  })
})

describe('E1.2 TagChips edges', () => {
  const render = (ids: string[], items: Parameters<typeof TagChips>[0]['items']) => renderToStaticMarkup(createElement(TagChips, { ids, items }))

  it('renders nothing for no ids', () => expect(render([], [])).toBe(''))

  it('an unknown id shows as itself in gray', () => {
    const html = render(['c-gone1'], [{ id: 'c-vip1', label: 'VIP', active: true, color: 'pink' }])
    expect(html).toContain('c-gone1')
    expect(html).toContain('c-gray')
    expect(html).not.toContain('VIP')
  })

  it('a hidden list item still shows with its label and colour', () => {
    const html = render(['c-old1'], [{ id: 'c-old1', label: 'Old', active: false, color: 'green' }])
    expect(html).toContain('Old')
    expect(html).toContain('c-green')
  })

  it('an item without a colour shows gray', () => {
    expect(render(['c-a1'], [{ id: 'c-a1', label: 'A', active: true }])).toContain('c-gray')
  })

  it('a colour value with markup cannot break out of the class attribute', () => {
    const html = render(['c-a1'], [{ id: 'c-a1', label: 'A', active: true, color: 'red" onmouseover="alert(1)' }])
    expect(html).not.toContain('onmouseover="alert(1)"')
  })

  it('a colour outside the palette falls back to gray', () => {
    expect(render(['c-a1'], [{ id: 'c-a1', label: 'A', active: true, color: 'neon' }])).toContain('c-gray')
  })

  it('HTML in a label or an unknown id is escaped', () => {
    const html = render(['c-a1', '<b>x</b>'], [{ id: 'c-a1', label: '<img src=x onerror=alert(1)>', active: true, color: 'red' }])
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<b>')
    expect(html).toContain('&lt;img')
    expect(html).toContain('&lt;b&gt;')
  })
})

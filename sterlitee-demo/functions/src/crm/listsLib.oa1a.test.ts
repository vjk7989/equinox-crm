import { describe, expect, it } from 'vitest'
import { activeListItems, validateValues, type FieldDef } from './customFieldsLib'
import { COLOR_NAMES, CUSTOM_ID, DEFAULT_LISTS, LIST_MODULES, MAX_CUSTOM_LISTS, MAX_ITEMS, MAX_LABEL, sanitizeCustomLists, sanitizeLists, selectableLists } from './listsLib'

// OA1 phase 1 (Dev A): custom lists and admin control over every list item.
const item = (id: string, label = id, extra: Record<string, unknown> = {}) => ({ id, label, active: true, ...extra })
const SEED_IDS = ['c-lossreasons', 'c-competitors', 'c-fundingsources', 'c-purchasetimelines']

describe('seed custom lists', () => {
  it('seeds the four lead lists only when the doc has no custom key', () => {
    const lists = sanitizeLists({})
    expect(Object.keys(lists.custom).sort()).toEqual([...SEED_IDS].sort())
    for (const id of SEED_IDS) expect(lists.custom[id].module).toBe('leads')
    expect(lists.custom['c-competitors'].items).toEqual([])
    expect(sanitizeLists(undefined).custom).toEqual(lists.custom)
  })

  it('keeps an empty saved custom map empty', () => {
    expect(sanitizeLists({ custom: {} }).custom).toEqual({})
  })

  it('seed item ids are valid, unique custom ids', () => {
    for (const list of Object.values(DEFAULT_LISTS.custom)) {
      const ids = list.items.map(entry => entry.id)
      expect(new Set(ids).size).toBe(ids.length)
      for (const id of ids) expect(id).toMatch(CUSTOM_ID)
    }
  })

  it('seeds survive their own sanitizer unchanged', () => {
    expect(sanitizeCustomLists(DEFAULT_LISTS.custom, {})).toEqual(DEFAULT_LISTS.custom)
  })

  it('does not share seed objects between calls', () => {
    const first = sanitizeLists({})
    first.custom['c-lossreasons'].items.push(item('c-zzzz'))
    expect(sanitizeLists({}).custom['c-lossreasons'].items.some(entry => entry.id === 'c-zzzz')).toBe(false)
  })

  it('treats a damaged custom value as an empty set, so deleted seeds do not come back', () => {
    for (const raw of [null, [], 'x', 42]) expect(sanitizeLists({ custom: raw }).custom).toEqual({})
    expect(Object.keys(sanitizeLists({}).custom).sort()).toEqual([...SEED_IDS].sort())
  })
})

describe('admin creates, renames, deletes custom lists and sets their module', () => {
  it('keeps a new list with its label and module', () => {
    const out = sanitizeCustomLists({ 'c-abcd12': { label: '  Reasons   to  buy ', module: 'deals', items: [item('c-aaaa', 'One')] } }, {})
    expect(out).toEqual({ 'c-abcd12': { label: 'Reasons to buy', module: 'deals', items: [{ id: 'c-aaaa', label: 'One', active: true }] } })
  })

  it('accepts every module and falls back to general for unknown ones', () => {
    for (const module of LIST_MODULES) expect(sanitizeCustomLists({ 'c-abcd': { label: 'L', module, items: [] } }, {})['c-abcd'].module).toBe(module)
    for (const module of ['LEADS', '', null, 5, '__proto__']) expect(sanitizeCustomLists({ 'c-abcd': { label: 'L', module, items: [] } }, {})['c-abcd'].module).toBe('general')
  })

  it('a deleted list stays deleted (only the saved lists come back)', () => {
    const { 'c-lossreasons': _gone, ...rest } = DEFAULT_LISTS.custom
    expect(Object.keys(sanitizeLists({ custom: rest }).custom)).not.toContain('c-lossreasons')
  })

  it('drops lists with empty or whitespace labels', () => {
    expect(sanitizeCustomLists({ 'c-abcd': { label: '   ', items: [] }, 'c-efgh': { label: '', items: [] }, 'c-ijkl': { items: [] } }, {})).toEqual({})
  })

  it('caps long list labels', () => {
    expect(sanitizeCustomLists({ 'c-abcd': { label: 'x'.repeat(10_000), items: [] } }, {})['c-abcd'].label).toHaveLength(MAX_LABEL)
  })

  it('caps the number of custom lists', () => {
    const raw = Object.fromEntries(Array.from({ length: MAX_CUSTOM_LISTS + 5 }, (_, at) => [`c-list${String(at).padStart(3, '0')}`, { label: 'L' + at, items: [] }]))
    expect(Object.keys(sanitizeCustomLists(raw, {}))).toHaveLength(MAX_CUSTOM_LISTS)
  })

  it('rejects hostile and non-custom list ids, including built-in list names', () => {
    const raw = JSON.parse('{"__proto__": {"label": "P", "items": []}, "constructor": {"label": "C", "items": []}, "sources": {"label": "S", "items": []}, "C-ABCD": {"label": "U", "items": []}, "c-ab": {"label": "short", "items": []}, "c-abcd": {"label": "ok", "items": []}}')
    const out = sanitizeCustomLists(raw, {})
    expect(Object.keys(out)).toEqual(['c-abcd'])
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype)
    expect(({} as Record<string, unknown>).label).toBeUndefined()
  })

  it('ignores non-object list entries', () => {
    expect(sanitizeCustomLists({ 'c-abcd': 'x', 'c-efgh': [1], 'c-ijkl': null }, {})).toEqual({})
  })

  it('selectableLists offers built-in lists by name and custom lists by id, with no id clash', () => {
    const lists = sanitizeLists({ custom: { 'c-abcd': { label: 'Sources', module: 'leads', items: [] } } })
    const options = selectableLists(lists)
    const ids = options.map(option => option.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toContain('sources')
    expect(options.find(option => option.id === 'c-abcd')?.label).toBe('Sources')
    expect(ids).not.toContain('custom')
    expect(ids).not.toContain('bookingStage')
  })

  it('selectableLists with no custom lists lists only built-ins', () => {
    expect(selectableLists(sanitizeLists({ custom: {} })).every(option => !option.id.startsWith('c-'))).toBe(true)
  })
})

describe('items in custom lists', () => {
  const sanitizeItems = (items: unknown) => sanitizeCustomLists({ 'c-abcd': { label: 'L', module: 'leads', items } }, {})['c-abcd'].items

  it('keeps order, renames, colours and hides', () => {
    const items = sanitizeItems([item('c-bbbb', 'B', { color: 'red' }), item('c-aaaa', 'A', { active: false }), item('c-cccc', 'C')])
    expect(items.map(entry => entry.id)).toEqual(['c-bbbb', 'c-aaaa', 'c-cccc'])
    expect(items[0].color).toBe('red')
    expect(items[1].active).toBe(false)
  })

  it('custom items never carry the system flag even when the doc claims it', () => {
    expect(sanitizeItems([item('c-aaaa', 'A', { system: true })])[0].system).toBeUndefined()
  })

  it('treats non-array items as empty', () => {
    for (const raw of [null, undefined, 'abc', { 0: item('c-aaaa') }, 7]) expect(sanitizeItems(raw)).toEqual([])
  })

  it('drops duplicate ids (first wins), bad ids, blank labels and non-objects', () => {
    const items = sanitizeItems([item('c-aaaa', 'First'), item('c-aaaa', 'Second'), item('Walk-in'), item('__proto__'), item('constructor'), item('c-bbbb', '   '), 'x', null, [1], item('c-cccc', 'ok')])
    expect(items.map(entry => [entry.id, entry.label])).toEqual([['c-aaaa', 'First'], ['c-cccc', 'ok']])
  })

  it('caps 10k items at MAX_ITEMS and huge labels at MAX_LABEL', () => {
    const items = sanitizeItems(Array.from({ length: 10_000 }, (_, at) => item(`c-i${String(at).padStart(5, '0')}`, 'y'.repeat(5000) + at)))
    expect(items).toHaveLength(MAX_ITEMS)
    expect(items[0].label).toHaveLength(MAX_LABEL)
    expect(items[0].id).toBe('c-i00000')
  })

  it('drops colours that are not colour names', () => {
    for (const color of ['#ff0000', 'RED', 'rgb(1,2,3)', 'red;background:url(x)', '', 5, null]) expect(sanitizeItems([item('c-aaaa', 'A', { color })])[0]).not.toHaveProperty('color')
    for (const color of COLOR_NAMES) expect(sanitizeItems([item('c-aaaa', 'A', { color })])[0].color).toBe(color)
  })

  it('non-boolean active defaults to shown', () => {
    expect(sanitizeItems([item('c-aaaa', 'A', { active: 'false' })])[0].active).toBe(true)
  })

  it('keeps every item hidden when the admin hid them all', () => {
    const items = sanitizeItems([item('c-aaaa', 'A', { active: false }), item('c-bbbb', 'B', { active: false })])
    expect(items.map(entry => entry.active)).toEqual([false, false])
  })
})

describe('built-in lists: admin may edit everything but cannot delete built-ins', () => {
  it('re-adds built-in items a saved doc omits, at the end, and keeps admin items', () => {
    const lists = sanitizeLists({ configs: [item('c-penthouse', 'Penthouse'), item('2BHK', 'Two bed')] })
    const ids = lists.configs.map(entry => entry.id)
    expect(ids.slice(0, 2)).toEqual(['c-penthouse', '2BHK'])
    for (const base of DEFAULT_LISTS.configs) expect(ids).toContain(base.id)
    expect(lists.configs.find(entry => entry.id === '2BHK')).toMatchObject({ label: 'Two bed', system: true })
    expect(lists.configs.find(entry => entry.id === 'c-penthouse')?.system).toBeUndefined()
  })

  it('a doc with an empty array still has every built-in item', () => {
    expect(sanitizeLists({ projects: [] }).projects.map(entry => entry.id)).toEqual(DEFAULT_LISTS.projects.map(entry => entry.id))
  })

  it('built-in item with a blank label keeps its default label', () => {
    expect(sanitizeLists({ temperatures: [item('Hot', '   ')] }).temperatures[0]).toMatchObject({ id: 'Hot', label: 'Hot' })
  })

  it('built-in items can be hidden, recoloured and reordered', () => {
    const lists = sanitizeLists({ temperatures: [item('Cold', 'Cold', { color: 'blue' }), item('Hot', 'Hot', { active: false }), item('Warm')] })
    expect(lists.temperatures.map(entry => entry.id)).toEqual(['Cold', 'Hot', 'Warm'])
    expect(lists.temperatures[0].color).toBe('blue')
    expect(lists.temperatures[1].active).toBe(false)
  })

  it('built-ins survive the item cap even with 10k admin items', () => {
    const lists = sanitizeLists({ cities: Array.from({ length: 10_000 }, (_, at) => item(`c-x${String(at).padStart(5, '0')}`)) })
    expect(lists.cities).toHaveLength(MAX_ITEMS)
    for (const base of DEFAULT_LISTS.cities) expect(lists.cities.some(entry => entry.id === base.id)).toBe(true)
  })

  it('a non-array built-in list falls back to defaults', () => {
    for (const raw of [null, {}, 'x']) expect(sanitizeLists({ sources: raw }).sources.map(entry => entry.id)).toEqual(DEFAULT_LISTS.sources.map(entry => entry.id))
  })

  it('does not let a custom list masquerade as a built-in list', () => {
    const lists = sanitizeLists({ custom: { sources: { label: 'Hijack', items: [] } } })
    expect(lists.custom).toEqual({})
    expect(lists.sources.map(entry => entry.id)).toEqual(DEFAULT_LISTS.sources.map(entry => entry.id))
  })
})

describe('validation against custom lists (records already using items)', () => {
  const def = (extra: Partial<FieldDef> = {}): FieldDef => ({ id: 'fundingSource', entity: 'leads', label: 'Funding source', type: 'select', listId: 'c-fundingsources', required: false, order: 10, section: '', viewRoles: [], editRoles: [], showInList: false, filterable: true, active: true, ...extra })

  it('accepts an active item of a custom list', () => {
    const lists = activeListItems(sanitizeLists({}))
    expect(validateValues([def()], { fundingSource: 'c-self' }, null, { lists }).ok).toBe(true)
  })

  // Hiding an item already stored on records: resending that value on edit fails validation.
  it('rejects a hidden item even if records already hold it', () => {
    const custom = { ...DEFAULT_LISTS.custom, 'c-fundingsources': { ...DEFAULT_LISTS.custom['c-fundingsources'], items: DEFAULT_LISTS.custom['c-fundingsources'].items.map(entry => ({ ...entry, active: entry.id !== 'c-self' })) } }
    const lists = activeListItems(sanitizeLists({ custom }))
    expect(validateValues([def()], { fundingSource: 'c-self' }, null, { lists }).errors.fundingSource).toMatch(/Not an item/)
    expect(validateValues([def()], { other: 1 }, null, { lists, partial: true }).ok).toBe(true)
  })

  // Deleting a custom list that a field points to: every value is rejected, and a required field blocks every save.
  it('a field whose list was deleted rejects every value', () => {
    const { 'c-fundingsources': _gone, ...rest } = DEFAULT_LISTS.custom
    const lists = activeListItems(sanitizeLists({ custom: rest }))
    expect(lists['c-fundingsources']).toBeUndefined()
    expect(validateValues([def()], { fundingSource: 'c-self' }, null, { lists }).ok).toBe(false)
    expect(validateValues([def({ required: true })], {}, null, { lists }).ok).toBe(false)
  })
})

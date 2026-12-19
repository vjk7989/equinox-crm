import { describe, expect, it } from 'vitest'
import { DEFAULT_FIELD_DEFS, FIELD_TYPES, MAX_CUSTOM_KEYS, MAX_FIELDS, MAX_TEXT, editableDefs, freshDefaultFieldDefs, protectBuiltIns, sanitizeFieldDefs as sanitizeWithTags, validateValues, visibleDefs, type FieldDef } from './customFieldsLib'

// The built-in tag fields are always present (tags.oa3.test.ts); these suites look at the rest.
const sanitizeFieldDefs = (raw: unknown) => sanitizeWithTags(raw).filter(def => !(def.id === 'tags' && def.builtIn))

// OA1 edge cases: admin-defined custom fields, value validation, built-in protection.
const def = (over: Partial<FieldDef> & { id: string }): FieldDef => ({
  entity: 'leads', label: over.id, type: 'text', required: false, order: 0, section: '', viewRoles: [], editRoles: [], showInList: false, filterable: false, active: true, ...over,
})
const LISTS = { colours: ['red', 'blue'] }

describe('sanitizeFieldDefs', () => {
  it('absent or non-array input gives the seeded lead fields, a saved empty array stays empty', () => {
    for (const raw of [undefined, null, 'x', 42, {}, { 0: def({ id: 'a' }) }]) expect(sanitizeFieldDefs(raw)).toEqual(DEFAULT_FIELD_DEFS)
    expect(sanitizeFieldDefs([])).toEqual([])
    expect(freshDefaultFieldDefs()).not.toBe(DEFAULT_FIELD_DEFS)
    expect(DEFAULT_FIELD_DEFS.map(field => field.id)).toEqual(['fundingSource', 'purchaseTimeline', 'decisionMakers'])
  })

  it('drops garbage entries and keeps valid ones', () => {
    const out = sanitizeFieldDefs([null, 1, 'x', [], {}, { id: 'ok', entity: 'leads', label: 'Ok', type: 'text' }, { id: 'bad', entity: 'leads', label: 'B', type: 'blob' }])
    expect(out.map(field => field.id)).toEqual(['ok'])
  })

  it('accepts every field type and any open entity string', () => {
    const out = sanitizeFieldDefs(FIELD_TYPES.map((type, index) => ({ id: `f${index}`, entity: `entity_${index}`, label: 'L', type, listId: 'colours' })))
    expect(out.map(field => field.type)).toEqual([...FIELD_TYPES])
    for (const entity of ['lead', 'unit', 'deal', 'customer', 'vendor', 'employee', 'broker_firm']) expect(sanitizeFieldDefs([{ id: 'a', entity, label: 'A', type: 'text' }])).toHaveLength(1)
  })

  it('rejects prototype-pollution and malformed ids and entities', () => {
    for (const id of ['__proto__', 'Constructor', '1abc', 'a-b', 'a b', '']) expect(sanitizeFieldDefs([{ id, entity: 'leads', label: 'L', type: 'text' }])).toEqual([])
    for (const entity of ['__proto__', 'L', 'Leads', 'a', '1x']) expect(sanitizeFieldDefs([{ id: 'a', entity, label: 'L', type: 'text' }])).toEqual([])
  })

  it('id boundary: 40 chars kept, 41 chars rejected (not truncated into a different id)', () => {
    expect(sanitizeFieldDefs([{ id: 'a'.repeat(40), entity: 'leads', label: 'L', type: 'text' }])).toHaveLength(1)
    expect(sanitizeFieldDefs([{ id: 'a'.repeat(41), entity: 'leads', label: 'L', type: 'text' }])).toEqual([])
  })

  it('entity boundary: 30 chars kept, 31 chars rejected (not truncated)', () => {
    expect(sanitizeFieldDefs([{ id: 'a', entity: 'e'.repeat(30), label: 'L', type: 'text' }])).toHaveLength(1)
    expect(sanitizeFieldDefs([{ id: 'a', entity: 'e'.repeat(31), label: 'L', type: 'text' }])).toEqual([])
  })

  it('select/multiselect need a list id; other types drop a stray listId', () => {
    expect(sanitizeFieldDefs([{ id: 'a', entity: 'leads', label: 'L', type: 'select' }])).toEqual([])
    expect(sanitizeFieldDefs([{ id: 'a', entity: 'leads', label: 'L', type: 'multiselect', listId: '../x' }])).toEqual([])
    expect(sanitizeFieldDefs([{ id: 'a', entity: 'leads', label: 'L', type: 'text', listId: 'colours' }])[0]).not.toHaveProperty('listId')
  })

  it('duplicate entity+id keeps the first; same id on another entity is allowed', () => {
    const out = sanitizeFieldDefs([
      { id: 'a', entity: 'leads', label: 'First', type: 'text' }, { id: 'a', entity: 'leads', label: 'Second', type: 'number' }, { id: 'a', entity: 'deals', label: 'Deal', type: 'text' },
    ])
    expect(out.map(field => `${field.entity}/${field.label}`)).toEqual(['leads/First', 'deals/Deal'])
  })

  it('caps the number of definitions at MAX_FIELDS', () => {
    const raw = Array.from({ length: MAX_FIELDS + 5 }, (_, index) => ({ id: `f${index}`, entity: `e${index % 3}x`, label: 'L', type: 'text' }))
    expect(sanitizeFieldDefs(raw)).toHaveLength(MAX_FIELDS)
  })

  it('normalises flags: required/active/builtIn, NaN order, junk roles, file not filterable', () => {
    const [out] = sanitizeFieldDefs([{ id: 'a', entity: 'leads', label: '  Name  ', type: 'file', required: 'yes', active: 0, builtIn: 'true', order: 'abc', filterable: true, viewRoles: ['sales', 'bad role', 7, 'sales'], editRoles: 'admin' }])
    expect(out).toMatchObject({ label: 'Name', required: false, active: true, order: 0, filterable: false, viewRoles: ['sales'], editRoles: [] })
    expect(out).not.toHaveProperty('builtIn')
    expect(sanitizeFieldDefs([{ id: 'a', entity: 'leads', label: 'L', type: 'text', active: false, order: Infinity }])[0]).toMatchObject({ active: false, order: 0 })
  })
})

describe('protectBuiltIns', () => {
  const builtIn = def({ id: 'core', type: 'select', listId: 'colours', label: 'Core', builtIn: true })

  it('a deleted built-in comes back', () => {
    expect(protectBuiltIns([], [builtIn])).toEqual([builtIn])
  })

  it('a built-in can be renamed, hidden and reordered but keeps id, entity, type, list and the flag', () => {
    const edited = { ...builtIn, label: 'Renamed', active: false, order: 9, type: 'text' as const, listId: undefined, builtIn: undefined }
    const [out] = protectBuiltIns([edited], [builtIn])
    expect(out).toMatchObject({ id: 'core', entity: 'leads', label: 'Renamed', active: false, order: 9, type: 'select', listId: 'colours', builtIn: true })
  })

  it('non built-ins can be deleted freely; a text built-in carries no listId key', () => {
    const plain = def({ id: 'plain' })
    const textBuiltIn = def({ id: 'note', builtIn: true })
    const out = protectBuiltIns([], [plain, textBuiltIn])
    expect(out.map(field => field.id)).toEqual(['note'])
    expect(out[0]).not.toHaveProperty('listId')
  })

  it('does not mutate its inputs', () => {
    const next = [def({ id: 'core', label: 'X' })]
    const snapshot = structuredClone(next)
    protectBuiltIns(next, [builtIn])
    expect(next).toEqual(snapshot)
  })
})

describe('visibleDefs / editableDefs', () => {
  const defs = [
    def({ id: 'b', order: 2 }), def({ id: 'a', order: 1 }), def({ id: 'hidden', active: false }), def({ id: 'other', entity: 'deals' }),
    def({ id: 'mgr', viewRoles: ['manager'] }), def({ id: 'ro', editRoles: ['manager'] }),
  ]
  it('filters by entity, active and view role, sorted by order', () => {
    expect(visibleDefs(defs, 'leads', 'sales').map(field => field.id)).toEqual(['ro', 'a', 'b'])
  })
  it('admin and the server (null) see every active field; edit roles apply', () => {
    expect(visibleDefs(defs, 'leads', 'admin').map(field => field.id)).toContain('mgr')
    expect(visibleDefs(defs, 'leads', null).map(field => field.id)).toContain('mgr')
    expect(editableDefs(defs, 'leads', 'sales').map(field => field.id)).not.toContain('ro')
    expect(editableDefs(defs, 'leads', 'manager').map(field => field.id)).toContain('ro')
  })
})

describe('validateValues', () => {
  it('null/undefined/non-object input is treated as empty', () => {
    for (const input of [null, undefined, 'x', 5, []]) expect(validateValues([def({ id: 'a' })], input, 'sales')).toEqual({ ok: true, values: {}, errors: {} })
    expect(validateValues([], { a: 1 }, 'sales')).toEqual({ ok: true, values: {}, errors: {} })
  })

  it('text: trimmed; MAX_TEXT boundary both sides; non-strings refused', () => {
    const defs = [def({ id: 't' })]
    expect(validateValues(defs, { t: '  hi  ' }, 'sales').values.t).toBe('hi')
    expect(validateValues(defs, { t: 'x'.repeat(MAX_TEXT) }, 'sales').ok).toBe(true)
    expect(validateValues(defs, { t: 'x'.repeat(MAX_TEXT + 1) }, 'sales').ok).toBe(false)
    expect(validateValues(defs, { t: 'x'.repeat(1_000_000) }, 'sales').ok).toBe(false)
    for (const bad of [5, true, {}, ['a']]) expect(validateValues(defs, { t: bad }, 'sales').ok).toBe(false)
  })

  it('number: numeric strings coerced; NaN, Infinity, junk refused', () => {
    const defs = [def({ id: 'n', type: 'number' })]
    expect(validateValues(defs, { n: ' 42 ' }, 'sales').values.n).toBe(42)
    expect(validateValues(defs, { n: 0 }, 'sales').values.n).toBe(0)
    expect(validateValues(defs, { n: -1.5 }, 'sales').values.n).toBe(-1.5)
    for (const bad of [NaN, Infinity, -Infinity, 'Infinity', 'abc', '1'.repeat(400), true, {}, [1]]) expect(validateValues(defs, { n: bad }, 'sales').ok, String(bad)).toBe(false)
  })

  it('date: strict YYYY-MM-DD calendar dates only, independent of TZ', () => {
    const defs = [def({ id: 'd', type: 'date' })]
    for (const good of ['2026-01-01', '2024-02-29', '2026-12-31']) expect(validateValues(defs, { d: good }, 'sales').values.d).toBe(good)
    for (const bad of ['2026-02-29', '2026-13-01', '2026-00-10', '2026-04-31', '26-01-01', '2026/01/01', '2026-01-01T00:00:00Z', 'today', 20260101, new Date()]) expect(validateValues(defs, { d: bad }, 'sales').ok, String(bad)).toBe(false)
  })

  it('checkbox: booleans and "true"/"false"; required needs true', () => {
    const defs = [def({ id: 'c', type: 'checkbox' })]
    expect(validateValues(defs, { c: 'true' }, 'sales').values.c).toBe(true)
    expect(validateValues(defs, { c: false }, 'sales').values.c).toBe(false)
    expect(validateValues(defs, { c: 'yes' }, 'sales').ok).toBe(false)
    const required = [def({ id: 'c', type: 'checkbox', required: true })]
    expect(validateValues(required, { c: false }, 'sales').ok).toBe(false)
    expect(validateValues(required, {}, 'sales').ok).toBe(false)
    expect(validateValues(required, { c: true }, 'sales').ok).toBe(true)
  })

  it('select: must be an active item of the referenced list; missing list refuses', () => {
    const defs = [def({ id: 's', type: 'select', listId: 'colours' })]
    expect(validateValues(defs, { s: 'red' }, 'sales', { lists: LISTS }).values.s).toBe('red')
    expect(validateValues(defs, { s: 'green' }, 'sales', { lists: LISTS }).ok).toBe(false)
    expect(validateValues(defs, { s: 'red' }, 'sales').ok).toBe(false)
    expect(validateValues(defs, { s: 'red' }, 'sales', { lists: {} }).ok).toBe(false)
    expect(validateValues(defs, { s: 'RED' }, 'sales', { lists: LISTS }).ok).toBe(false)
    expect(validateValues(defs, { s: ['red'] }, 'sales', { lists: LISTS }).ok).toBe(false)
    // a list called like an Object.prototype member must not count as present
    expect(validateValues([def({ id: 's', type: 'select', listId: 'constructor' })], { s: 'x' }, 'sales', { lists: {} }).ok).toBe(false)
  })

  it('multiselect: deduplicated, every item active, size limit', () => {
    const defs = [def({ id: 'm', type: 'multiselect', listId: 'colours' })]
    expect(validateValues(defs, { m: ['red', 'red', 'blue'] }, 'sales', { lists: LISTS }).values.m).toEqual(['red', 'blue'])
    expect(validateValues(defs, { m: ['red', 'green'] }, 'sales', { lists: LISTS }).ok).toBe(false)
    expect(validateValues(defs, { m: 'red' }, 'sales', { lists: LISTS }).ok).toBe(false)
    expect(validateValues(defs, { m: Array(51).fill('red') }, 'sales', { lists: LISTS }).ok).toBe(false)
    expect(validateValues(defs, { m: [] }, 'sales', { lists: LISTS }).values.m).toBeNull()
  })

  it('file: only custom/ storage paths, no traversal, length limit', () => {
    const defs = [def({ id: 'f', type: 'file' })]
    expect(validateValues(defs, { f: 'custom/leads/L1/f/a.pdf' }, 'sales').ok).toBe(true)
    for (const bad of ['custom/../secret', 'other/a.pdf', '/custom/a', 'custom/' + 'a'.repeat(300), 'C:\\custom\\a.pdf', 'https://evil/x', 5]) expect(validateValues(defs, { f: bad }, 'sales').ok, String(bad)).toBe(false)
  })

  it('required enforced on create, skipped by partial unless the key is sent empty', () => {
    const defs = [def({ id: 'r', required: true })]
    expect(validateValues(defs, {}, 'sales').errors).toHaveProperty('r')
    expect(validateValues(defs, { r: null }, 'sales').ok).toBe(false)
    expect(validateValues(defs, {}, 'sales', { partial: true })).toEqual({ ok: true, values: {}, errors: {} })
    expect(validateValues(defs, { r: '' }, 'sales', { partial: true }).ok).toBe(false)
  })

  it('required text cannot be satisfied with whitespace only', () => {
    expect(validateValues([def({ id: 'r', required: true })], { r: '   ' }, 'sales').ok).toBe(false)
  })

  it('a sent empty value clears (null), an unsent one is left out', () => {
    const defs = [def({ id: 'a' }), def({ id: 'b', type: 'number' })]
    expect(validateValues(defs, { a: '' }, 'sales')).toEqual({ ok: true, values: { a: null }, errors: {} })
  })

  it('fields the role cannot view or edit are dropped, admin and server pass', () => {
    const defs = [def({ id: 'mgrOnly', editRoles: ['manager'] }), def({ id: 'secret', viewRoles: ['manager'] })]
    const sales = validateValues(defs, { mgrOnly: 'x', secret: 'y' }, 'sales')
    expect(sales.values).toEqual({})
    for (const role of ['manager', 'admin', null]) expect(validateValues(defs, { mgrOnly: 'x', secret: 'y' }, role).values).toEqual({ mgrOnly: 'x', secret: 'y' })
  })

  it('required field the role cannot edit does not block that role', () => {
    expect(validateValues([def({ id: 'r', required: true, editRoles: ['manager'] })], {}, 'sales').ok).toBe(true)
  })

  it('inactive (hidden) fields are ignored, even when required', () => {
    expect(validateValues([def({ id: 'h', active: false, required: true })], { h: 'x' }, 'sales')).toEqual({ ok: true, values: {}, errors: {} })
  })

  it('unknown keys are ignored; output never exceeds the defs', () => {
    const input = Object.fromEntries(Array.from({ length: 1000 }, (_, index) => [`k${index}`, 'v']))
    const out = validateValues([def({ id: 'k1' })], input, 'sales')
    expect(Object.keys(out.values)).toEqual(['k1'])
  })

  it('output map stays within MAX_CUSTOM_KEYS even with more defs for one entity', () => {
    const defs = Array.from({ length: MAX_CUSTOM_KEYS + 1 }, (_, index) => def({ id: `f${index}` }))
    const input = Object.fromEntries(defs.map(field => [field.id, 'x']))
    expect(Object.keys(validateValues(defs, input, 'sales').values).length).toBeLessThanOrEqual(MAX_CUSTOM_KEYS)
  })

  it('prototype-pollution keys in values do nothing', () => {
    const input = JSON.parse('{"__proto__": {"polluted": true}, "constructor": {"prototype": {"polluted": true}}, "a": "x"}')
    const out = validateValues([def({ id: 'a' })], input, 'sales')
    expect(out.values).toEqual({ a: 'x' })
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(Object.getPrototypeOf(out.values)).toBe(Object.prototype)
  })

  it('a field whose id shadows an Object.prototype member is not read from the prototype', () => {
    // sanitizeFieldDefs accepts these ids (they match ^[a-z][A-Za-z0-9]*$)
    expect(sanitizeFieldDefs([{ id: 'constructor', entity: 'leads', label: 'C', type: 'text' }])).toHaveLength(0)
    for (const id of ['constructor', 'toString', 'valueOf', 'hasOwnProperty']) {
      expect(validateValues([def({ id })], {}, 'sales'), id).toEqual({ ok: true, values: {}, errors: {} })
      expect(validateValues([def({ id, required: true })], {}, 'sales').ok, `${id} required`).toBe(false)
    }
  })

  it('duplicate ids in defs do not produce conflicting output', () => {
    const out = validateValues([def({ id: 'a' }), def({ id: 'a', type: 'number' })], { a: 'hello' }, 'sales')
    // either the first def wins or the conflict is reported; it must not silently accept a text value for a number field
    expect(out.ok === false || out.values.a === 'hello').toBe(true)
  })

  it('accepts already-sanitised garbage end to end', () => {
    const defs = sanitizeFieldDefs([{ id: 'n', entity: 'leads', label: 'N', type: 'number', required: true }, 'junk', null])
    expect(validateValues(defs, { n: '7' }, 'sales')).toEqual({ ok: true, values: { n: 7 }, errors: {} })
  })
})

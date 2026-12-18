import { describe, expect, it } from 'vitest'
import { emptyColumnKeys, loadChoices, saveChoices, visibleColumns } from './columns'

const cols = [{ key: 'name' }, { key: 'city' }, { key: 'budget', kind: 'money' }, { key: 'config' }]
const rows = [{ name: 'A', city: '', budget: 0, config: 'undefined' }, { name: 'B', city: undefined, budget: 0, config: null }]

describe('list columns (#47)', () => {
  it('hides columns empty in every loaded row, treating legacy undefined text and zero money as empty', () => {
    expect(emptyColumnKeys(cols, rows, ['name'])).toEqual(['city', 'budget', 'config'])
  })

  it('keeps a column once any row has a value, and never hides the kept title column', () => {
    expect(emptyColumnKeys(cols, [...rows, { name: '', city: 'Hosur' }], ['name'])).toEqual(['budget', 'config'])
    expect(emptyColumnKeys([{ key: 'name' }], [{ name: '' }], ['name'])).toEqual([])
  })

  it('nothing is hidden while no rows are loaded', () => {
    expect(emptyColumnKeys(cols, [], ['name'])).toEqual([])
  })

  it('a column can say what counts as a value (budget: a range or a legacy number)', () => {
    const budget = { key: 'budget', hasValue: (row: Record<string, unknown>) => Boolean(row.budgetRange) || Number(row.budget) > 0 }
    expect(emptyColumnKeys([budget], [{ budget: 0 }], [])).toEqual(['budget'])
    expect(emptyColumnKeys([budget], [{ budget: 0, budgetRange: 'Under ₹50L' }], [])).toEqual([])
    expect(emptyColumnKeys([budget], [{ budget: 4000000 }], [])).toEqual([])
  })

  it('user choices override the automatic hiding', () => {
    expect(visibleColumns(cols, rows, { city: true, name: false }, ['name']).map(column => column.key)).toEqual(['name', 'city'])
  })

  it('choices are stored per user and module and survive bad data', () => {
    const data = new Map<string, string>()
    const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value) } }
    saveChoices('Ravi@x.com', 'leads', { city: false }, storage)
    expect(loadChoices('ravi@x.com', 'leads', storage)).toEqual({ city: false })
    expect(loadChoices('meera@x.com', 'leads', storage)).toEqual({})
    data.set('sterlitee.columns.ravi@x.com.leads', '{"a":1,"b":true}')
    expect(loadChoices('ravi@x.com', 'leads', storage)).toEqual({ b: true })
    data.set('sterlitee.columns.ravi@x.com.leads', 'nope')
    expect(loadChoices('ravi@x.com', 'leads', storage)).toEqual({})
  })
})

describe('custom columns and filters (OA1.9)', async () => {
  const { customDisplay, customFilterDefs, customListColumns, matchesCustomFilters, withCustomColumns } = await import('./columns')
  const { freshDefaultLists } = await import('../../functions/src/crm/listsLib')
  const lists = freshDefaultLists()
  const def = (extra: Record<string, unknown>) => ({ id: 'f', entity: 'leads', label: 'F', type: 'text', required: false, order: 1, section: '', viewRoles: [], editRoles: [], showInList: false, filterable: false, active: true, ...extra }) as never

  it('only showInList fields the role may see become columns, with flat cf_ values', () => {
    const fields = [def({ id: 'a', showInList: true }), def({ id: 'b', showInList: true, viewRoles: ['manager'] }), def({ id: 'c' })]
    const columns = customListColumns(fields, 'leads', 'executive', lists)
    expect(columns.map(column => column.key)).toEqual(['cf_a'])
    expect(withCustomColumns([{ id: '1', custom: { a: 'x', b: 'secret' } }], columns)[0]).toMatchObject({ cf_a: 'x' })
  })

  it('formats values for display', () => {
    expect(customDisplay(def({ type: 'checkbox' }), true, lists)).toBe('Yes')
    expect(customDisplay(def({ type: 'file' }), 'custom/leads/L1/f/a.pdf', lists)).toBe('a.pdf')
    expect(customDisplay(def({ type: 'select', listId: 'sources' }), lists.sources[0].id, lists)).toBe(lists.sources[0].label)
    expect(customDisplay(def({}), null, lists)).toBe('')
  })

  it('filters by select value and by date range', () => {
    const defs = customFilterDefs([def({ id: 's', type: 'select', listId: 'sources', filterable: true }), def({ id: 'd', type: 'date', filterable: true }), def({ id: 't', filterable: true })], 'leads', 'admin')
    expect(defs.map(item => item.id)).toEqual(['s', 'd'])
    const row = { custom: { s: 'x', d: '2026-02-10' } }
    expect(matchesCustomFilters(row, defs, { s: 'x' })).toBe(true)
    expect(matchesCustomFilters(row, defs, { s: 'y' })).toBe(false)
    expect(matchesCustomFilters(row, defs, { 'd:from': '2026-02-01', 'd:to': '2026-02-28' })).toBe(true)
    expect(matchesCustomFilters(row, defs, { 'd:from': '2026-03-01' })).toBe(false)
    expect(matchesCustomFilters({}, defs, { 'd:to': '2026-03-01' })).toBe(false)
    expect(matchesCustomFilters({}, defs, {})).toBe(true)
  })
})

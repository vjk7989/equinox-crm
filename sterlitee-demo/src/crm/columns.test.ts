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

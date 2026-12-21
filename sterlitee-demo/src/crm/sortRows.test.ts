import { describe, expect, it } from 'vitest'
import { sortRows } from './sortRows'

const names = (rows: { id: string }[]) => rows.map(row => row.id).join(',')

describe('sortRows', () => {
  const configs = [{ id: 'a', config: '3 BHK' }, { id: 'b', config: '' }, { id: 'c', config: '2 BHK' }, { id: 'd', config: '10 BHK Villa' }, { id: 'e' }]
  it('sorts strings naturally and keeps blanks last in both directions', () => {
    expect(names(sortRows(configs, { k: 'config', d: 1 }))).toBe('c,a,d,b,e')
    expect(names(sortRows(configs, { k: 'config', d: -1 }))).toBe('d,a,c,b,e')
  })
  it('the two directions differ', () => {
    expect(names(sortRows(configs, { k: 'config', d: 1 }))).not.toBe(names(sortRows(configs, { k: 'config', d: -1 })))
  })
  const budgets = [{ id: 'a', budget: 500 }, { id: 'b', budget: 0 }, { id: 'c', budget: 100 }, { id: 'd' }, { id: 'e', budget: 900 }]
  it('puts blank or zero numbers last in both directions', () => {
    expect(names(sortRows(budgets, { k: 'budget', d: 1 }, undefined, true))).toBe('c,a,e,b,d')
    expect(names(sortRows(budgets, { k: 'budget', d: -1 }, undefined, true))).toBe('e,a,c,b,d')
  })
  it('uses the given value, e.g. a label instead of an id', () => {
    const rows = [{ id: 'x', c: 'z1' }, { id: 'y', c: 'z2' }]
    const label: Record<string, string> = { z1: 'Villa', z2: 'Apartment' }
    expect(names(sortRows(rows, { k: 'c', d: 1 }, row => label[String(row.c)]))).toBe('y,x')
  })
  it('does not change the input', () => {
    const copy = [...budgets]
    sortRows(budgets, { k: 'budget', d: 1 }, undefined, true)
    expect(budgets).toEqual(copy)
  })
})

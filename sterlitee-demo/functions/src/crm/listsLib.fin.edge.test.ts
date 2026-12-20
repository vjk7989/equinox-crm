import { describe, expect, it } from 'vitest'
import { sanitizeLists } from './listsLib'

const FINANCE_LISTS = ['departments', 'expenseHeads', 'vendorKinds'] as const

describe('finance lists: edges', () => {
  it.each([[undefined], [null], ['garbage'], [[]], [{}], [{ departments: 'x', expenseHeads: null, vendorKinds: 5 }]])('damaged or old document %j gets defaults', raw => {
    const lists = sanitizeLists(raw)
    for (const name of FINANCE_LISTS) {
      expect(lists[name].length).toBeGreaterThan(0)
      expect(lists[name].every(item => item.active)).toBe(true)
    }
  })
  it('archived items stay in the list as inactive, never removed', () => {
    const lists = sanitizeLists({ expenseHeads: [{ id: 'Materials', label: 'Materials', active: false }] })
    expect(lists.expenseHeads.find(item => item.id === 'Materials')).toMatchObject({ active: false })
  })
  it('a custom item whose name repeats a default, in another case, is dropped', () => {
    const lists = sanitizeLists({ vendorKinds: [{ id: 'c-dup0001', label: 'CONTRACTOR' }] })
    expect(lists.vendorKinds.filter(item => item.label.toLowerCase() === 'contractor')).toHaveLength(1)
  })
  it('a custom item with a non-custom id is dropped', () => {
    const lists = sanitizeLists({ departments: [{ id: 'Ops', label: 'Ops' }] })
    expect(lists.departments.some(item => item.id === 'Ops')).toBe(false)
  })
  it('a renamed default keeps its id', () => {
    const lists = sanitizeLists({ departments: [{ id: 'HR', label: 'People' }] })
    expect(lists.departments.find(item => item.id === 'HR')?.label).toBe('People')
  })
  it('the seeded items are client data, not built-in (FIN-B5)', () => {
    // FIN-B5: "client data, archivable, not built-in" — seeded finance items should not carry the system marker.
    const lists = sanitizeLists(undefined)
    for (const name of FINANCE_LISTS) expect(lists[name].filter(item => item.system)).toEqual([])
  })
})

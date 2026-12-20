import { describe, expect, it } from 'vitest'
import { freshDefaultLists, sanitizeLists, selectableLists } from './listsLib'
import questions from '../../../questionnaire/questions.json'

const findQuestion = (node: unknown, id: string): { options: string[] } | undefined => {
  if (!node || typeof node !== 'object') return undefined
  if ((node as { id?: string }).id === id) return node as { options: string[] }
  for (const child of Object.values(node)) { const hit = findQuestion(child, id); if (hit) return hit }
  return undefined
}

describe('finance lists', () => {
  it('seeds departments from the questionnaire options', () => {
    const options = findQuestion(questions, 'finance.departments')!.options.filter(label => !label.startsWith('Not sure'))
    expect(sanitizeLists(undefined).departments.map(item => item.id)).toEqual(options)
  })
  it('old documents without the lists get defaults', () => {
    const lists = sanitizeLists({ sources: [] })
    for (const name of ['departments', 'expenseHeads', 'vendorKinds'] as const) expect(lists[name].length).toBeGreaterThan(0)
  })
  it('items can be archived, removed and added; seeded again only without a stored list', () => {
    const lists = sanitizeLists({ departments: [{ id: 'Sales', label: 'Sales', active: false }, { id: 'c-ops01', label: 'Operations' }], vendorKinds: [] })
    expect(lists.departments.find(item => item.id === 'Sales')?.active).toBe(false)
    expect(lists.departments.find(item => item.id === 'c-ops01')?.label).toBe('Operations')
    expect(lists.departments.map(item => item.id)).not.toContain('Legal')
    expect(lists.vendorKinds).toEqual([])
    expect(sanitizeLists({ departments: 'x' }).departments.map(item => item.id)).toContain('Legal')
  })
  it('appear in the lists editor with titles', () => {
    const titles = Object.fromEntries(selectableLists(freshDefaultLists()).map(list => [list.id, list.label]))
    expect(titles).toMatchObject({ departments: 'Departments', expenseHeads: 'Expense heads', vendorKinds: 'Vendor kinds' })
  })
})

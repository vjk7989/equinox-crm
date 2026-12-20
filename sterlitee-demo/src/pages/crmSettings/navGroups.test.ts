import { describe, expect, it } from 'vitest'
import { groupSections } from './navGroups'

const items = [
  { id: 'whatsapp', title: 'WhatsApp' },
  { id: 'lead-options', title: 'Lead options' },
  { id: 'brand-new', title: 'Brand new' },
]

describe('groupSections', () => {
  it('groups in display order and keeps unknown ids', () => {
    const groups = groupSections(items, '')
    expect(groups.map(group => group.heading)).toEqual(['Leads and sales', 'Integrations', 'System'])
    expect(groups[2].items[0].id).toBe('brand-new')
  })
  it('filters by title, ignoring case', () => {
    const groups = groupSections(items, ' WHATS ')
    expect(groups).toHaveLength(1)
    expect(groups[0].items.map(item => item.id)).toEqual(['whatsapp'])
  })
  it('returns nothing when no title matches', () => {
    expect(groupSections(items, 'zzz')).toEqual([])
  })
})

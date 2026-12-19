import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { sanitizeLists } from '../../../functions/src/crm/listsLib'
import { confirmText, auditDetail, tagChanges, tagsSkipped, MAX_TAGS } from '../../crm/bulkActions'
import { DEFAULT_CRM_SETTINGS } from '../../crm/crmSettings'
import { TagFilter } from '../../crm/TagChips'
import { matchesCustomFilters } from '../../crm/columns'
import { LEADS_STORE } from '../../data/records'
import { SECTIONS } from '../CrmSettings'
import { TAG_SECTION_LISTS, TagsSection } from './TagsSection'

describe('Tags settings section', () => {
  it('is registered and shows the four tag lists', () => {
    expect(SECTIONS.some(section => section.id === 'tags' && section.component === TagsSection)).toBe(true)
    const settings = { ...DEFAULT_CRM_SETTINGS, lists: sanitizeLists({ leadTags: [{ id: 'c-vip1', label: 'VIP Buyer', active: true, color: 'pink' }] }) }
    const html = renderToStaticMarkup(createElement(TagsSection, { settings, save: () => undefined, notify: () => undefined, roles: [] }))
    for (const item of TAG_SECTION_LISTS) expect(html).toContain(item.title)
    expect(html).toContain('VIP Buyer')
  })
})

describe('bulk tag', () => {
  it('confirm text and audit use the bulk_update event', () => {
    expect(confirmText('tag', 3, 'Add tag "VIP"', 'deal')).toBe('Add tag "VIP" on 3 deals?')
    expect(confirmText('tag', 1, 'Add tag "VIP"')).toBe('Add tag "VIP" on 1 lead?')
    expect(auditDetail('tag', 3)).toEqual({ event: 'bulk_update', detail: 'tag 3' })
  })
  it('reports the rows that hit the 50-tag cap and keeps their existing tags', () => {
    const fifty = Array.from({ length: MAX_TAGS }, (_, index) => `c-t${String(index).padStart(4, '0')}`)
    const rows = [{ id: 'a', custom: { tags: fifty } }, { id: 'b' }]
    expect(tagsSkipped(rows, ['c-new01'], [])).toEqual(['c-new01'])
    expect(tagChanges(rows, ['c-new01'], []).map(change => change.id)).toEqual(['b'])
  })
  it('a bulk tag changes only custom.tags of each row and leaves other custom values', () => {
    let doc = LEADS_STORE.fromRemote({ added: [{ id: 'L1', name: 'A', phone: '1', custom: { fundingSource: 'self', tags: ['c-a1'] } }, { id: 'L2', name: 'B', phone: '2' }] })
    const rows = LEADS_STORE.merge(doc) as unknown as Record<string, unknown>[]
    for (const change of tagChanges(rows, ['c-b1'], ['c-a1'])) doc = LEADS_STORE.patch(doc, change.id, change.changes)
    const after = Object.fromEntries((LEADS_STORE.merge(doc) as unknown as { id: string; custom: Record<string, unknown> }[]).map(row => [row.id, row.custom]))
    expect(after.L1).toEqual({ fundingSource: 'self', tags: ['c-b1'] })
    expect(after.L2).toEqual({ tags: ['c-b1'] })
  })
})

describe('tag filter', () => {
  const items = [{ id: 'c-a1', label: 'Alpha', active: true }, { id: 'c-b1', label: 'Beta', active: true }, { id: 'c-h1', label: 'Hidden', active: false }]
  it('lists active tags and marks the picked ones', () => {
    const html = renderToStaticMarkup(createElement(TagFilter, { label: 'Tags', items, value: 'c-b1', onChange: () => undefined }))
    expect(html).toContain('Alpha')
    expect(html).not.toContain('Hidden')
    expect(html).toMatch(/checked=""[^>]*\/>Beta|Beta/)
  })
  it('matches rows that have any of the picked tags', () => {
    const def = { id: 'tags', type: 'multiselect' } as never
    expect(matchesCustomFilters({ custom: { tags: ['c-b1'] } }, [def], { tags: 'c-a1|c-b1' })).toBe(true)
    expect(matchesCustomFilters({ custom: { tags: ['c-z1'] } }, [def], { tags: 'c-a1|c-b1' })).toBe(false)
  })
})

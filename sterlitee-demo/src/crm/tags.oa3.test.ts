import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_FIELD_DEFS, TAG_LISTS, protectBuiltIns, sanitizeFieldDefs, validateValues, activeListItems } from '../../functions/src/crm/customFieldsLib'
import { sanitizeLists } from '../../functions/src/crm/listsLib'
import { tagChanges } from './bulkActions'
import { customFilterDefs, matchesCustomFilters } from './columns'
import { TagChips } from './TagChips'

const tagsOf = (defs: ReturnType<typeof sanitizeFieldDefs>, entity: string) => defs.find(def => def.entity === entity && def.id === 'tags')

describe('built-in tag fields', () => {
  it('exist for leads, units, deals and customers with no saved fields and with saved ones', () => {
    for (const defs of [sanitizeFieldDefs(undefined), sanitizeFieldDefs([]), sanitizeFieldDefs(DEFAULT_FIELD_DEFS)]) {
      for (const [entity, listId] of Object.entries(TAG_LISTS)) expect(tagsOf(defs, entity)).toMatchObject({ type: 'multiselect', listId, builtIn: true, showInList: true, filterable: true, active: true })
    }
    expect(sanitizeFieldDefs(DEFAULT_FIELD_DEFS).filter(def => def.id === 'fundingSource')).toHaveLength(1)
  })
  it('the admin can relabel, hide and reorder them, but not retarget or retype', () => {
    const edited = [{ ...tagsOf(sanitizeFieldDefs([]), 'leads')!, label: 'Labels', active: false, order: 5, type: 'text', listId: 'sources' }]
    expect(tagsOf(sanitizeFieldDefs(edited), 'leads')).toMatchObject({ label: 'Labels', active: false, order: 5, type: 'multiselect', listId: 'leadTags', builtIn: true })
  })
  it('cannot be dropped by saving or sanitising', () => {
    const previous = sanitizeFieldDefs([])
    expect(tagsOf(protectBuiltIns([], previous), 'units')).toBeDefined()
    expect(tagsOf(sanitizeFieldDefs([{ id: 'x' }]), 'deals')).toBeDefined()
  })
  it('accept ids of the tag list', () => {
    const defs = sanitizeFieldDefs([])
    const lists = activeListItems(sanitizeLists({ leadTags: [{ id: 'c-vip1', label: 'VIP', active: true }] }))
    expect(validateValues(defs.filter(def => def.entity === 'leads'), { tags: ['c-vip1'] }, 'admin', { lists }).ok).toBe(true)
    expect(validateValues(defs.filter(def => def.entity === 'leads'), { tags: ['c-nope'] }, 'admin', { lists }).ok).toBe(false)
  })
})

describe('tag filter', () => {
  const defs = customFilterDefs(sanitizeFieldDefs([]), 'leads', 'admin')
  const row = (tags?: unknown) => ({ id: 'a', custom: tags === undefined ? {} : { tags } })
  it('is offered for the tags field', () => expect(defs.map(def => def.id)).toContain('tags'))
  it('matches rows that have any of the picked tags', () => {
    expect(matchesCustomFilters(row(['x', 'y']), defs, { tags: 'y|z' })).toBe(true)
    expect(matchesCustomFilters(row(['x']), defs, { tags: 'y|z' })).toBe(false)
    expect(matchesCustomFilters(row(), defs, { tags: 'y' })).toBe(false)
    expect(matchesCustomFilters(row(), defs, {})).toBe(true)
  })
})

describe('tagChanges', () => {
  it('adds and removes, writes only custom.tags and skips unchanged rows', () => {
    const rows = [{ id: '1', name: 'A', custom: { tags: ['a', 'b'], other: 1 } }, { id: '2' }, { id: '3', custom: { tags: ['a'] } }]
    expect(tagChanges(rows, ['a', 'c'], ['b'])).toEqual([
      { id: '1', changes: { custom: { tags: ['a', 'c'] } } },
      { id: '2', changes: { custom: { tags: ['a', 'c'] } } },
      { id: '3', changes: { custom: { tags: ['a', 'c'] } } },
    ])
    expect(tagChanges(rows, [], ['zzz'])).toEqual([])
  })
})

describe('TagChips', () => {
  it('uses the item colour and falls back to the id', () => {
    const html = renderToStaticMarkup(createElement(TagChips, { ids: ['c-vip1', 'gone'], items: [{ id: 'c-vip1', label: 'VIP', active: true, color: 'pink' }] }))
    expect(html).toContain('c-pink')
    expect(html).toContain('VIP')
    expect(html).toContain('gone')
    expect(html).toContain('c-gray')
  })
})

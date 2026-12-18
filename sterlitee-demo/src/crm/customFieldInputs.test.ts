import { describe, expect, it } from 'vitest'
import { freshDefaultLists } from '../../functions/src/crm/listsLib'
import type { FieldDef } from '../../functions/src/crm/customFieldsLib'
import { checkCustom, customValuesOf, filePath, groupBySection } from './customFieldInputs'
import { itemsOfList } from './columns'
import { LEADS_STORE } from '../data/records'
import { planChanges } from '../data/crmCollections'

const def = (extra: Partial<FieldDef>): FieldDef => ({ id: 'f1', entity: 'leads', label: 'F1', type: 'text', required: false, order: 10, section: '', viewRoles: [], editRoles: [], showInList: false, filterable: false, active: true, ...extra })
const lists = freshDefaultLists()

describe('custom field inputs', () => {
  it('validates only the entity defs and blocks bad input', () => {
    const fields = [def({ id: 'n', type: 'number', label: 'Count' }), def({ id: 'x', entity: 'deals', required: true })]
    expect(checkCustom(fields, 'leads', 'executive', lists, { n: '12' }, false)).toMatchObject({ ok: true, values: { n: 12 } })
    expect(checkCustom(fields, 'leads', 'executive', lists, { n: 'abc' }, true).errors.n).toContain('number')
    expect(checkCustom(fields, 'deals', 'executive', lists, {}, false).ok).toBe(false)
  })

  it('drops values of fields the role may not edit', () => {
    const fields = [def({ id: 'a', editRoles: ['manager'] }), def({ id: 'b' })]
    expect(checkCustom(fields, 'leads', 'executive', lists, { a: 'x', b: 'y' }, true).values).toEqual({ b: 'y' })
  })

  it('finds built-in and admin list items', () => {
    expect(itemsOfList(lists, 'sources').length).toBeGreaterThan(0)
    expect(itemsOfList(lists, 'nope')).toEqual([])
  })

  it('groups by section with unsectioned fields first', () => {
    const groups = groupBySection([def({ id: 'a', section: 'Buying' }), def({ id: 'b' }), def({ id: 'c', section: 'Buying' })])
    expect(groups.map(group => [group.section, group.defs.map(item => item.id)])).toEqual([['', ['b']], ['Buying', ['a', 'c']]])
  })

  it('builds the storage path for a file field', () => {
    expect(filePath('leads', 'L1', 'f1', 'my file.pdf')).toBe('custom/leads/L1/f1/my_file.pdf')
  })

  it('reads the custom map off a record', () => {
    expect(customValuesOf({ custom: { a: 1 } })).toEqual({ a: 1 })
    expect(customValuesOf({ custom: 'x' })).toEqual({})
  })
})

describe('record store keeps custom values and source fields', () => {
  const remote = (extra: Record<string, unknown>) => LEADS_STORE.fromRemote({ added: [{ id: 'L1', name: 'A', phone: '1', ...extra }] })
  it('keeps valid custom keys, drops bad ones', () => {
    const [row] = LEADS_STORE.merge(remote({ custom: { fundingSource: 'self', 'bad key': 'x', obj: { a: 1 }, ok: true }, firstSource: 'google', landingPage: '/lp' })) as unknown as Record<string, unknown>[]
    expect(row.custom).toEqual({ fundingSource: 'self', ok: true })
    expect(row).toMatchObject({ firstSource: 'google', landingPage: '/lp' })
  })

  it('stamps updatedBy on lead updates only', () => {
    const before = remote({})
    const after = LEADS_STORE.patch(before, 'L1', { name: 'B' })
    expect(planChanges('leads', before, after, null, 'me@x.com').updates[0].fields).toMatchObject({ name: 'B', updatedBy: 'me@x.com' })
    expect(planChanges('leads', before, after, null).updates[0].fields).not.toHaveProperty('updatedBy')
    expect(planChanges('leads', before, before, null, 'me@x.com').updates).toEqual([])
  })

  it('writes only the changed custom keys as field paths', () => {
    const before = remote({ custom: { a: 'x', c: 'z' } })
    const after = LEADS_STORE.patch(before, 'L1', { custom: { a: 'x', b: 2, c: 'z' } })
    expect(planChanges('leads', before, after, null, 'me@x.com').updates[0].fields).toEqual({ 'custom.b': 2, updatedBy: 'me@x.com' })
    expect(planChanges('leads', before, LEADS_STORE.patch(before, 'L1', { custom: { a: 'x', c: 'z' } }), null).updates).toEqual([])
  })
})

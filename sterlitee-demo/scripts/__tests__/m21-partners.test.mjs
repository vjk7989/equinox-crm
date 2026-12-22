import { describe, expect, it } from 'vitest'
import { buildPlan } from '../migrate/m21-partners.mjs'

const input = {
  list: [{ id: 'c-aaa111', label: 'Acme', active: true }, { id: 'c-bbb222', label: 'Hidden', active: false }],
  profiles: [{ id: 'c-aaa111', data: { name: 'Acme LLP', pan: 'abcde1234f', gstin: 'bad' } }, { id: 'Old Text', data: { name: 'Old Text', pan: 'ABCDE1234F' } }],
  entries: [{ id: 'C-1', data: { partnerId: 'acme' } }, { id: 'C-2', data: { partnerId: 'a/b' } }],
}
const fields = write => write.update.fields

describe('m21 partners', () => {
  it('keeps ids, marks all active, and counts without naming anyone', () => {
    const { writes, report } = buildPlan(input)
    expect(writes.map(write => write.update.name.split('/').pop())).toEqual(['c-aaa111', 'c-bbb222', 'Old Text', 'acme'])
    expect(writes.every(write => write.currentDocument.exists === false && fields(write).status.stringValue === 'active')).toBe(true)
    expect(fields(writes[0])).toMatchObject({ pan: { stringValue: 'ABCDE1234F' }, gstin: { stringValue: '' }, listItemId: { stringValue: 'c-aaa111' } })
    expect(fields(writes[1]).archived.booleanValue).toBe(true)
    expect(report).toMatchObject({ created: 4, notOnList: 2, matchesListNameOnly: 1, sharedPan: 1, unusableId: 1 })
    expect(Object.values(report).every(value => typeof value === 'number')).toBe(true)
  })

  it('names listed partners that share a PAN by id only', () => {
    const profiles = [...input.profiles, { id: 'c-bbb222', data: { pan: 'ABCDE1234F' } }]
    expect(buildPlan({ ...input, profiles }).sharedPanIds).toEqual(['c-aaa111', 'c-bbb222'])
  })

  it('builds one entry and record per lead name, ignoring case and spaces, without rewriting leads', () => {
    const leads = ['Big  Homes', 'big homes', 'Big Homes', 'Acme', 'c-bbb222', '', 'New Co'].map((partner, n) => ({ id: `L${n}`, data: { partner } }))
    const { writes, report, newNames } = buildPlan({ leads, list: input.list })
    expect(newNames).toEqual([{ label: 'Big Homes', leads: 3 }, { label: 'New Co', leads: 1 }])
    expect(report).toMatchObject({ leadsWithPartner: 6, distinctLeadNames: 4, spellingVariants: 2, leadNamesAlreadyKnown: 1, newFromLeads: 2, leadsWithTextNotId: 5 })
    expect(Object.values(report).every(value => typeof value === 'number')).toBe(true)
    const names = writes.map(write => write.update.name.split('/documents/')[1])
    expect(names).toHaveLength(5)
    expect(names.some(name => name.startsWith('crm_leads'))).toBe(false)
    const list = writes.at(-1).update.fields.doc.mapValue.fields.lists.mapValue.fields.channelPartners.arrayValue.values
    expect(list).toHaveLength(4)
    expect(writes.at(-1).updateMask.fieldPaths).toEqual(['doc.lists.channelPartners', 'updatedAt'])
    const ids = newNames.map((item, n) => list[2 + n].mapValue.fields.id.stringValue)
    expect(ids.every(id => /^c-[a-z0-9]{4,24}$/.test(id))).toBe(true)
    const after = { leads, list: [...input.list, ...newNames.map((item, n) => ({ id: ids[n], label: item.label, active: true }))] }
    expect(buildPlan(after).newNames).toEqual([])
  })

  it('creates nothing the second time', () => {
    const existing = buildPlan(input).writes.map(write => ({ id: write.update.name.split('/').pop() }))
    expect(buildPlan({ ...input, existing }).writes).toEqual([])
  })
})

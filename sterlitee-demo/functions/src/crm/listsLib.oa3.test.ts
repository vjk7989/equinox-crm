import { describe, expect, it } from 'vitest'
import { DEFAULT_LISTS, sanitizeLists, selectableLists } from './listsLib'

const NEW_LISTS = ['leadTags', 'unitTags', 'dealTags', 'customerTags', 'agreementStatuses', 'registrationStatuses', 'constructionStatuses', 'restrictionTypes', 'ownerParties'] as const

describe('phase 3 lists', () => {
  it('a document without them gets the defaults', () => {
    const lists = sanitizeLists({})
    for (const name of NEW_LISTS) expect(lists[name]).toEqual(DEFAULT_LISTS[name])
    expect(lists.restrictionTypes.map(item => item.id)).toEqual(['Legal hold', 'Lien', 'Dispute', 'Not released for sale'])
    expect(lists.ownerParties.map(item => item.id)).toEqual(['Developer', 'Landowner'])
  })
  it('stored edits (rename, hide, colour, custom item) are kept and built-ins come back', () => {
    const lists = sanitizeLists({ ownerParties: [{ id: 'Developer', label: 'Builder', active: false, color: 'red' }, { id: 'c-trust', label: 'Trust', active: true }], unitTags: [{ id: 'c-corner', label: 'Corner', active: true, color: 'pink' }] })
    expect(lists.ownerParties.find(item => item.id === 'Developer')).toMatchObject({ label: 'Builder', active: false, color: 'red', system: true })
    expect(lists.ownerParties.map(item => item.id)).toEqual(['Developer', 'c-trust', 'Landowner'])
    expect(lists.unitTags).toEqual([{ id: 'c-corner', label: 'Corner', active: true, color: 'pink' }])
  })
  it('tag lists may be empty or fully hidden; status lists keep one item active', () => {
    const lists = sanitizeLists({ leadTags: [{ id: 'c-vip1', label: 'VIP', active: false }], agreementStatuses: DEFAULT_LISTS.agreementStatuses.map(item => ({ ...item, active: false })) })
    expect(lists.leadTags.every(item => !item.active)).toBe(true)
    expect(lists.agreementStatuses.some(item => item.active)).toBe(true)
  })
  it('the new lists can be picked by dropdown fields', () => {
    const ids = selectableLists(sanitizeLists({})).map(item => item.id)
    for (const name of NEW_LISTS) expect(ids).toContain(name)
  })
})

describe('phase 3 flags', () => {
  it('Hold is blocked and Possession is closed by default; others are not', () => {
    const lists = sanitizeLists({})
    expect(lists.unitStatuses.filter(item => item.blocked).map(item => item.id)).toEqual(['Hold'])
    expect(lists.dealStages.filter(item => item.closed).map(item => item.id)).toEqual(['Possession'])
  })
  it('stored lists without the flags take the built-in default; stored flags win', () => {
    const lists = sanitizeLists({ unitStatuses: [{ id: 'Hold', label: 'Hold', active: true }, { id: 'c-legal', label: 'Legal', active: true, blocked: true }], dealStages: [{ id: 'Possession', label: 'Possession', active: true, closed: false }, { id: 'c-done', label: 'Done', active: true, closed: true }] })
    expect(lists.unitStatuses.find(item => item.id === 'Hold')?.blocked).toBe(true)
    expect(lists.unitStatuses.find(item => item.id === 'c-legal')?.blocked).toBe(true)
    expect(lists.unitStatuses.find(item => item.id === 'Sold')?.blocked).toBe(false)
    expect(lists.dealStages.find(item => item.id === 'Possession')?.closed).toBe(false)
    expect(lists.dealStages.find(item => item.id === 'c-done')?.closed).toBe(true)
  })
})

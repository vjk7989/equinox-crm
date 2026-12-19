import { describe, expect, it } from 'vitest'
import { DEFAULT_LISTS, MAX_ITEMS, freshDefaultLists, sanitizeLists, selectableLists, type ConfigItem } from './listsLib'

// E0.1 edge cases: new lists and flags default when missing; stored lists stay as the admin left them.
const NEW_LISTS = ['agreementStatuses', 'registrationStatuses', 'constructionStatuses', 'restrictionTypes', 'ownerParties'] as const
const TAG_LISTS = ['leadTags', 'unitTags', 'dealTags', 'customerTags'] as const
const strip = (items: ConfigItem[], keys: string[]) => items.map(item => Object.fromEntries(Object.entries(item).filter(([key]) => !keys.includes(key))))

// A document saved before E0.1: no new keys, no blocked/closed flags, plus admin edits.
const legacyDoc = () => {
  const lists = freshDefaultLists() as unknown as Record<string, unknown>
  for (const key of [...NEW_LISTS, ...TAG_LISTS]) delete lists[key]
  lists.unitStatuses = strip(lists.unitStatuses as ConfigItem[], ['blocked'])
  lists.dealStages = strip(lists.dealStages as ConfigItem[], ['closed'])
  ;(lists.unitStatuses as Array<Record<string, unknown>>).push({ id: 'c-reserved', label: 'Reserved for VIP', active: true, color: 'pink', bookable: false, locked: true, available: false, tile: true })
  ;(lists.sources as Array<Record<string, unknown>>)[0].label = 'Walk in (office)'
  lists.bookingStage = 'Agreement'
  return lists
}

describe('sanitizeLists with a document that predates E0.1', () => {
  const stored = legacyDoc()
  const lists = sanitizeLists(JSON.parse(JSON.stringify(stored))) as unknown as Record<string, unknown>

  it('every list the document had comes back unchanged (apart from the new flags)', () => {
    for (const [key, value] of Object.entries(stored)) {
      if (key === 'unitStatuses') expect(strip(lists.unitStatuses as ConfigItem[], ['blocked'])).toEqual(value)
      else if (key === 'dealStages') expect(strip(lists.dealStages as ConfigItem[], ['closed'])).toEqual(value)
      else expect(lists[key], key).toEqual(value)
    }
  })
  it('the new lists default when missing', () => {
    for (const key of [...NEW_LISTS, ...TAG_LISTS]) expect(lists[key], key).toEqual(DEFAULT_LISTS[key])
    expect((lists.restrictionTypes as ConfigItem[]).map(item => item.id)).toEqual(['Legal hold', 'Lien', 'Dispute', 'Not released for sale'])
    expect((lists.ownerParties as ConfigItem[]).map(item => item.id)).toEqual(['Developer', 'Landowner'])
  })
  it('missing flags default: Hold blocked, Possession closed, everything else (incl. admin items) false', () => {
    const blocked = (lists.unitStatuses as Array<ConfigItem & { blocked: boolean }>).filter(item => item.blocked).map(item => item.id)
    const closed = (lists.dealStages as Array<ConfigItem & { closed: boolean }>).filter(item => item.closed).map(item => item.id)
    expect(blocked).toEqual(['Hold'])
    expect(closed).toEqual(['Possession'])
    expect((lists.unitStatuses as Array<Record<string, unknown>>).find(item => item.id === 'c-reserved')).toMatchObject({ blocked: false })
  })
  it('sanitizing twice is stable', () => {
    expect(sanitizeLists(lists)).toEqual(lists)
  })
  it('null, undefined, array and string documents give the full defaults including the new lists', () => {
    for (const raw of [null, undefined, [], 'x', 7]) {
      const out = sanitizeLists(raw)
      for (const key of NEW_LISTS) expect(out[key]).toEqual(DEFAULT_LISTS[key])
    }
  })
})

describe('blocked / closed flags as stored', () => {
  const unitStatuses = (entries: Array<Record<string, unknown>>) => sanitizeLists({ unitStatuses: entries }).unitStatuses
  it('admin may move blocked off Hold and onto another status', () => {
    const out = unitStatuses([{ id: 'Hold', label: 'Hold', blocked: false }, { id: 'Available', label: 'Available', blocked: true }])
    expect(out.find(item => item.id === 'Hold')?.blocked).toBe(false)
    expect(out.find(item => item.id === 'Available')?.blocked).toBe(true)
  })
  it('non-boolean blocked falls back to the built-in default, never coerced from truthy values', () => {
    const out = unitStatuses([{ id: 'Hold', label: 'Hold', blocked: 'no' }, { id: 'Sold', label: 'Sold', blocked: 1 }, { id: 'Booked', label: 'Booked', blocked: 'true' }, { id: 'c-limbo', label: 'Limbo', blocked: {} }])
    expect(out.find(item => item.id === 'Hold')?.blocked).toBe(true)
    expect(out.find(item => item.id === 'Sold')?.blocked).toBe(false)
    expect(out.find(item => item.id === 'Booked')?.blocked).toBe(false)
    expect(out.find(item => item.id === 'c-limbo')?.blocked).toBe(false)
  })
  it('more than one blocked status is kept as the admin set it', () => {
    const out = unitStatuses([{ id: 'Hold', label: 'Hold', blocked: true }, { id: 'c-blockb', label: 'Second hold', blocked: true }])
    expect(out.filter(item => item.blocked).map(item => item.id)).toEqual(['Hold', 'c-blockb'])
  })
  it('non-boolean closed falls back to the default; closed on an early stage is the admin\'s choice', () => {
    const stages = sanitizeLists({ dealStages: [{ id: 'Possession', label: 'Possession', closed: 'yes' }, { id: 'Enquiry', label: 'Enquiry', closed: true }, { id: 'Registration', label: 'Registration', closed: null }] }).dealStages
    expect(stages.find(item => item.id === 'Possession')?.closed).toBe(true)
    expect(stages.find(item => item.id === 'Enquiry')?.closed).toBe(true)
    expect(stages.find(item => item.id === 'Registration')?.closed).toBe(false)
  })
  it('blocked never leaks onto other lists and closed never onto unit statuses', () => {
    const out = sanitizeLists({ restrictionTypes: [{ id: 'Lien', label: 'Lien', blocked: true, closed: true }], unitStatuses: [{ id: 'Hold', label: 'Hold', closed: true }] })
    expect(out.restrictionTypes[1]).not.toHaveProperty('blocked')
    expect(out.restrictionTypes[1]).not.toHaveProperty('closed')
    expect(out.unitStatuses.find(item => item.id === 'Hold')).not.toHaveProperty('closed')
  })
})

describe('admin items in the new lists', () => {
  it('an admin item using a built-in id is that built-in (relabel kept, still system), duplicates dropped', () => {
    const out = sanitizeLists({ restrictionTypes: [{ id: 'Lien', label: 'Bank lien', color: 'red' }, { id: 'Lien', label: 'Second lien' }, { id: 'c-court', label: 'Court order' }] }).restrictionTypes
    expect(out.filter(item => item.id === 'Lien')).toEqual([{ id: 'Lien', label: 'Bank lien', active: true, color: 'red', system: true }])
    expect(out.map(item => item.id)).toEqual(['Lien', 'c-court', 'Legal hold', 'Dispute', 'Not released for sale'])
    expect(out.find(item => item.id === 'c-court')).not.toHaveProperty('system')
  })
  it('ids that are neither built-in nor c-xxxx are dropped, including case variants of built-ins', () => {
    const out = sanitizeLists({ ownerParties: [{ id: 'developer', label: 'dev' }, { id: '', label: 'Blank' }, { id: 7, label: 'Num' }, { id: 'c-jv', label: 'too short' }, { id: 'c-jvpartner', label: 'JV partner' }] }).ownerParties
    expect(out.map(item => item.id)).toEqual(['c-jvpartner', 'Developer', 'Landowner'])
  })
  it('a custom list keyed with a built-in list name is ignored and does not duplicate a selectable list', () => {
    const lists = sanitizeLists({ custom: { restrictionTypes: { label: 'Fake', module: 'inventory', items: [] }, 'c-ownership': { label: 'Restriction types', module: 'inventory', items: [] } } })
    expect(Object.keys(lists.custom)).toEqual(['c-ownership'])
    const ids = selectableLists(lists).map(item => item.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const key of [...NEW_LISTS, ...TAG_LISTS]) expect(ids).toContain(key)
  })
  it('built-ins of the new lists cannot be deleted: an empty or broken stored list restores them', () => {
    for (const raw of [[], 'x', null, { 0: 'a' }]) expect(sanitizeLists({ restrictionTypes: raw }).restrictionTypes).toEqual(DEFAULT_LISTS.restrictionTypes)
  })
  it('a fully hidden status list gets its first item back; tag lists may stay empty or all hidden', () => {
    const hidden = sanitizeLists({ ownerParties: [{ id: 'Developer', label: 'Developer', active: false }, { id: 'Landowner', label: 'Landowner', active: false }], leadTags: [{ id: 'c-vipx', label: 'VIP', active: false }] })
    expect(hidden.ownerParties[0].active).toBe(true)
    expect(hidden.leadTags).toEqual([{ id: 'c-vipx', label: 'VIP', active: false }])
    expect(sanitizeLists({ unitTags: [] }).unitTags).toEqual([])
  })
  it('caps a tag list at MAX_ITEMS (boundary 50 kept, 51st dropped)', () => {
    const items = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `c-tag${String(index).padStart(3, '0')}`, label: `Tag ${index}` }))
    expect(sanitizeLists({ dealTags: items(MAX_ITEMS) }).dealTags).toHaveLength(MAX_ITEMS)
    expect(sanitizeLists({ dealTags: items(MAX_ITEMS + 1) }).dealTags).toHaveLength(MAX_ITEMS)
  })
  it('caps a status list with built-ins: built-ins always survive the cap', () => {
    const custom = Array.from({ length: 60 }, (_, index) => ({ id: `c-st${String(index).padStart(3, '0')}`, label: `S ${index}` }))
    const out = sanitizeLists({ agreementStatuses: custom }).agreementStatuses
    expect(out).toHaveLength(MAX_ITEMS)
    for (const id of ['Not started', 'Drafted', 'Signed']) expect(out.map(item => item.id)).toContain(id)
  })
  it('bad colours are dropped, junk keys never survive', () => {
    const out = sanitizeLists({ constructionStatuses: [{ id: 'Completed', label: 'Done', color: 'evil', junk: 1, system: false }] }).constructionStatuses
    expect(out[0]).toEqual({ id: 'Completed', label: 'Done', active: true, system: true })
  })
  it('DEFAULT_LISTS stays frozen including the new lists', () => {
    expect(Object.isFrozen(DEFAULT_LISTS.restrictionTypes)).toBe(true)
    expect(Object.isFrozen(DEFAULT_LISTS.unitStatuses[1])).toBe(true)
  })
})

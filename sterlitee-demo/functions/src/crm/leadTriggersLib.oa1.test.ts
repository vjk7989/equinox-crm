import { describe, expect, it } from 'vitest'
import { DEFAULT_TRACKED_FIELDS, changeBody, isContactActivity, planFieldChanges, planFirstSource, planLastContact, sanitizeHistory } from './leadTriggersLib'

// OA1.7 edge cases: first-source stamp, field change history, last contact.
const AT = new Date('2026-12-18T18:45:00.000Z')

describe('sanitizeHistory', () => {
  it('absent or damaged gives defaults; an empty array stays empty', () => {
    for (const raw of [undefined, null, 'x', {}, { trackedFields: 'budgetRange' }]) expect(sanitizeHistory(raw).trackedFields).toEqual(DEFAULT_TRACKED_FIELDS)
    expect(sanitizeHistory({ trackedFields: [] }).trackedFields).toEqual([])
  })
  it('keeps custom.<id> and plain names, drops junk and prototype keys, dedupes', () => {
    const out = sanitizeHistory({ trackedFields: ['custom.vip', ' city ', 'city', '__proto__', 'custom.__proto__', 'a.b.c', '1x', 7, null, ''] }).trackedFields
    expect(out).toEqual(['custom.vip', 'city'])
  })
  it('caps at 60 entries', () => {
    expect(sanitizeHistory({ trackedFields: Array.from({ length: 80 }, (_, index) => `f${index}`) }).trackedFields).toHaveLength(60)
  })
})

describe('planFirstSource', () => {
  it('stamps once from source', () => {
    expect(planFirstSource({ source: ' Website ' }, AT)).toEqual({ firstSource: 'Website', firstSourceAt: AT.toISOString() })
  })
  it('never overwrites an existing first source', () => {
    expect(planFirstSource({ source: 'Meta', firstSource: 'Website' }, AT)).toBeNull()
  })
  it('nothing for deleted lead, missing/blank/non-string source', () => {
    for (const after of [null, {}, { source: '' }, { source: '   ' }, { source: 5 }, { source: null }]) expect(planFirstSource(after as never, AT)).toBeNull()
  })
  it('an empty stored firstSource is treated as unset', () => {
    expect(planFirstSource({ source: 'Meta', firstSource: '' }, AT)).toMatchObject({ firstSource: 'Meta' })
    expect(planFirstSource({ source: 'Meta', firstSource: null }, AT)).toMatchObject({ firstSource: 'Meta' })
  })
})

describe('planFieldChanges', () => {
  const tracked = ['city', 'budgetRange', 'custom.vip', 'score']
  it('no changes on create (before null) or delete (after null)', () => {
    expect(planFieldChanges(null, { city: 'Pune' }, tracked, 'a@x', AT)).toEqual([])
    expect(planFieldChanges({ city: 'Pune' }, null, tracked, 'a@x', AT)).toEqual([])
  })
  it('one entry per changed tracked field, untracked ignored', () => {
    const out = planFieldChanges({ city: 'Pune', name: 'A' }, { city: 'Goa', name: 'B', budgetRange: '1-2Cr' }, tracked, 'a@x', AT)
    expect(out).toEqual([
      { field: 'city', from: 'Pune', to: 'Goa', by: 'a@x', at: AT.toISOString() },
      { field: 'budgetRange', from: null, to: '1-2Cr', by: 'a@x', at: AT.toISOString() },
    ])
  })
  it('null, undefined, empty string and empty array are the same (no entry)', () => {
    const empties = [undefined, null, '', []]
    for (const from of empties) for (const to of empties) expect(planFieldChanges({ city: from }, { city: to }, ['city'], 'x', AT)).toEqual([])
  })
  it('0 and false are values, not empty', () => {
    expect(planFieldChanges({ score: null }, { score: 0 }, ['score'], 'x', AT)).toHaveLength(1)
    expect(planFieldChanges({ score: false }, {}, ['score'], 'x', AT)).toHaveLength(1)
  })
  it('custom.<id> and a plain custom field name both track record.custom', () => {
    expect(planFieldChanges({ custom: { vip: 'no' } }, { custom: { vip: 'yes' } }, ['custom.vip'], 'x', AT)).toMatchObject([{ field: 'custom.vip', from: 'no', to: 'yes' }])
    expect(planFieldChanges({ custom: { vip: 'no' } }, { custom: { vip: 'yes' } }, ['vip'], 'x', AT)).toMatchObject([{ field: 'vip', from: 'no', to: 'yes' }])
    expect(planFieldChanges({}, { custom: { vip: 'yes' } }, ['custom.vip'], 'x', AT)).toHaveLength(1)
    expect(planFieldChanges({ custom: 'junk' }, { custom: null }, ['custom.vip'], 'x', AT)).toEqual([])
  })
  it('array values compared by content', () => {
    expect(planFieldChanges({ custom: { tags: ['a', 'b'] } }, { custom: { tags: ['a', 'b'] } }, ['custom.tags'], 'x', AT)).toEqual([])
    expect(changeBody(planFieldChanges({ custom: { tags: ['a'] } }, { custom: { tags: ['a', 'b'] } }, ['custom.tags'], 'x', AT)[0])).toBe('custom.tags changed: a -> a, b')
  })
  it('identical input is deterministic', () => {
    const before = { city: 'A' }
    const after = { city: 'B' }
    expect(planFieldChanges(before, after, ['city'], 'x', AT)).toEqual(planFieldChanges(before, after, ['city'], 'x', AT))
  })
  it('changeBody shows empty for cleared values', () => {
    expect(changeBody({ field: 'city', from: 'Pune', to: null, by: 'x', at: '' })).toBe('city changed: Pune -> empty')
  })
})

describe('isContactActivity / planLastContact', () => {
  const at = '2026-12-18T10:00:00.000Z'
  it('call, note, meeting count; other kinds do not', () => {
    for (const kind of ['call', 'note', 'meeting']) expect(isContactActivity({ kind, at, author_email: 'rep@sterlitee.com' })).toBe(true)
    for (const kind of ['system', 'email', 'task', undefined]) expect(isContactActivity({ kind, at })).toBe(false)
  })
  it('bot intake notes are ignored, but bot calls (mcube) count', () => {
    for (const bot of ['website', 'meta', 'googleads', 'mcube', 'calendar']) expect(isContactActivity({ kind: 'note', at, author_email: `${bot}@sterlitee.com` })).toBe(false)
    expect(isContactActivity({ kind: 'call', at, author_email: 'mcube@sterlitee.com' })).toBe(true)
    expect(isContactActivity({ kind: 'note', at, author_email: 'websiteteam@sterlitee.com' })).toBe(true)
  })
  it('missing or non-string at is not contact', () => {
    for (const value of [undefined, '', 5, { seconds: 1 }]) expect(isContactActivity({ kind: 'call', at: value })).toBe(false)
  })
  it('only moves forward: equal or older events change nothing (replay, out of order)', () => {
    expect(planLastContact({ kind: 'call', at }, undefined)).toBe(at)
    expect(planLastContact({ kind: 'call', at }, at)).toBeNull()
    expect(planLastContact({ kind: 'call', at: '2026-12-17T10:00:00.000Z' }, at)).toBeNull()
    expect(planLastContact({ kind: 'call', at: '2026-12-19T10:00:00.000Z' }, at)).toBe('2026-12-19T10:00:00.000Z')
    expect(planLastContact({ kind: 'system', at: '2027-01-01T00:00:00.000Z' }, at)).toBeNull()
  })
  it('a non-date at string is refused (would otherwise block every later contact)', () => {
    expect(planLastContact({ kind: 'call', at: 'zzz' }, at)).toBeNull()
  })
  it('compares instants, not strings, when an offset timestamp arrives', () => {
    // 15:00+05:30 is 09:30Z, earlier than the stored 10:00Z
    expect(planLastContact({ kind: 'call', at: '2026-12-18T15:00:00+05:30' }, at)).toBeNull()
  })
})

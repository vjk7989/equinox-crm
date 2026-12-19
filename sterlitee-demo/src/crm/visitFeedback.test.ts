import { describe, expect, it } from 'vitest'
import type { FieldDef } from '../../functions/src/crm/customFieldsLib'
import type { Lists } from '../../functions/src/crm/listsLib'
import { canCheckIn, feedbackCheck, feedbackDefs, isFeedback } from './visitFeedback'

const def = (extra: Partial<FieldDef>): FieldDef => ({ id: 'f', entity: 'visits', label: 'F', type: 'text', required: false, order: 10, section: 'Feedback', viewRoles: [], editRoles: [], showInList: false, filterable: false, active: true, ...extra })
const lists = { custom: {} } as unknown as Lists

describe('feedback fields', () => {
  it('picks active visit fields of the Feedback section, any letter case', () => {
    const fields = [def({ id: 'a' }), def({ id: 'b', section: ' feedback ' }), def({ id: 'c', section: 'Other' }), def({ id: 'd', entity: 'leads' }), def({ id: 'e', active: false })]
    expect(feedbackDefs(fields, 'executive').map(item => item.id)).toEqual(['a', 'b'])
    expect(isFeedback(def({ section: 'Notes' }))).toBe(false)
  })
  it('respects the roles that may edit a field', () => {
    expect(feedbackDefs([def({ id: 'a', editRoles: ['manager'] })], 'executive')).toEqual([])
  })
})

describe('feedbackCheck', () => {
  const fields = [def({ id: 'rating', required: true, type: 'number', label: 'Rating' }), def({ id: 'note' }), def({ id: 'other', section: 'Misc', required: true })]
  it('does not ask for a form when the admin set no feedback fields', () => {
    expect(feedbackCheck([], 'executive', lists, {}, {})).toMatchObject({ ok: true, needsForm: false })
  })
  it('blocks completion until required feedback is given', () => {
    const result = feedbackCheck(fields, 'executive', lists, {}, {})
    expect(result.ok).toBe(false)
    expect(result.errors.rating).toBeTruthy()
    expect(result.errors.other).toBeUndefined()
  })
  it('accepts when the required feedback is entered or already stored', () => {
    expect(feedbackCheck(fields, 'executive', lists, {}, { rating: '4' })).toMatchObject({ ok: true, values: { rating: 4 } })
    expect(feedbackCheck(fields, 'executive', lists, { rating: 5 }, {})).toMatchObject({ ok: true })
  })
})

describe('canCheckIn', () => {
  const now = new Date(2026, 11, 19, 15, 0)
  const visit = (extra = {}) => ({ when: new Date(2026, 11, 19, 10, 0).toISOString(), status: 'Scheduled', ...extra })
  it('opens on the visit day only', () => {
    expect(canCheckIn(visit(), now)).toBe(true)
    expect(canCheckIn(visit({ when: new Date(2026, 11, 20, 10, 0).toISOString() }), now)).toBe(false)
    expect(canCheckIn(visit({ when: new Date(2026, 11, 18, 23, 0).toISOString() }), now)).toBe(false)
  })
  it('reads a date-only value as that calendar day', () => {
    expect(canCheckIn(visit({ when: '2026-12-19' }), now)).toBe(true)
    expect(canCheckIn(visit({ when: '2026-12-20' }), now)).toBe(false)
  })
  it('is closed once checked in or when the visit is not open', () => {
    expect(canCheckIn(visit({ checkedInAt: '2026-12-19T04:00:00Z' }), now)).toBe(false)
    for (const status of ['Completed', 'Cancelled', 'No-show']) expect(canCheckIn(visit({ status }), now)).toBe(false)
    expect(canCheckIn(visit({ status: 'Rescheduled' }), now)).toBe(true)
  })
  it('ignores an unreadable date', () => {
    expect(canCheckIn(visit({ when: 'soon' }), now)).toBe(false)
  })
})

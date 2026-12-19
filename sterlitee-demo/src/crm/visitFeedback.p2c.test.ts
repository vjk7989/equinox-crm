import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FieldDef } from '../../functions/src/crm/customFieldsLib'
import type { Lists } from '../../functions/src/crm/listsLib'

// OA2.10 edge cases. Check-in follows the user's local calendar day, so this file runs in India time.
process.env.TZ = 'Asia/Kolkata'
const { canCheckIn, currentPlace, feedbackCheck } = await import('./visitFeedback')
const inIndia = new Date('2026-12-19T18:29:00Z').getHours() === 23

const def = (extra: Partial<FieldDef>): FieldDef => ({ id: 'f', entity: 'visits', label: 'F', type: 'text', required: false, order: 10, section: 'Feedback', viewRoles: [], editRoles: [], showInList: false, filterable: false, active: true, ...extra })
const lists = { custom: {} } as unknown as Lists
const open = (when: string, extra: Partial<{ status: string; checkedInAt: string }> = {}) => ({ when, status: 'Scheduled', ...extra })

describe.skipIf(!inIndia)('canCheckIn around midnight IST', () => {
  const visit = open('2026-12-19T15:00:00+05:30')
  it('23:59 IST on the visit day is still that day (UTC date also 19th)', () => {
    expect(canCheckIn(visit, new Date('2026-12-19T18:29:00Z'))).toBe(true)
  })
  it('00:01 IST next day is closed even though the UTC date is still the 19th', () => {
    expect(canCheckIn(visit, new Date('2026-12-19T18:31:00Z'))).toBe(false)
  })
  it('00:30 IST on the visit day is open even though the UTC date is still the 18th', () => {
    expect(canCheckIn(visit, new Date('2026-12-18T19:00:00Z'))).toBe(true)
  })
  it('a visit at 00:15 IST (stored as the previous UTC day) checks in on its IST day', () => {
    expect(canCheckIn(open('2026-12-19T18:45:00.000Z'), new Date('2026-12-20T05:00:00Z'))).toBe(true)
    expect(canCheckIn(open('2026-12-19T18:45:00.000Z'), new Date('2026-12-19T12:00:00Z'))).toBe(false)
  })
  it('a date-only visit is that calendar day, whichever UTC date it is', () => {
    expect(canCheckIn(open('2026-12-19'), new Date('2026-12-18T19:00:00Z'))).toBe(true)
    expect(canCheckIn(open('2026-12-19T00:00:00.000Z'), new Date('2026-12-19T18:29:00Z'))).toBe(true)
    expect(canCheckIn(open('2026-12-19'), new Date('2026-12-19T18:31:00Z'))).toBe(false)
  })
})

describe('canCheckIn gates', () => {
  const now = new Date('2026-12-19T06:00:00Z')
  it('Rescheduled is open; Completed, Cancelled and unknown statuses are not', () => {
    expect(canCheckIn(open('2026-12-19', { status: 'Rescheduled' }), now)).toBe(true)
    for (const status of ['Completed', 'Cancelled', 'No show', '', 'scheduled']) expect(canCheckIn(open('2026-12-19', { status }), now)).toBe(false)
  })
  it('an already checked-in visit cannot check in again', () => {
    expect(canCheckIn(open('2026-12-19', { checkedInAt: '2026-12-19T05:00:00.000Z' }), now)).toBe(false)
  })
  it('an empty or broken date never opens check-in', () => {
    expect(canCheckIn(open(''), now)).toBe(false)
    expect(canCheckIn(open('not a date'), now)).toBe(false)
  })
  it('yesterday and tomorrow are closed', () => {
    expect(canCheckIn(open('2026-12-18'), now)).toBe(false)
    expect(canCheckIn(open('2026-12-20'), now)).toBe(false)
  })
})

describe('feedbackCheck edges', () => {
  const required = def({ id: 'rating', required: true, type: 'number', label: 'Rating' })
  it('a value saved earlier satisfies the requirement', () => {
    expect(feedbackCheck([required], 'executive', lists, { rating: 4 }, {})).toMatchObject({ ok: true, needsForm: true })
  })
  it('clearing a saved value in the form blocks completion again', () => {
    expect(feedbackCheck([required], 'executive', lists, { rating: 4 }, { rating: null }).ok).toBe(false)
  })
  it('only optional feedback fields: the form shows but completion is not blocked', () => {
    expect(feedbackCheck([def({ id: 'note' })], 'executive', lists, {}, {})).toMatchObject({ ok: true, needsForm: true })
  })
  it('inactive or other-entity required fields do not block', () => {
    expect(feedbackCheck([def({ id: 'a', required: true, active: false }), def({ id: 'b', required: true, entity: 'leads' })], 'executive', lists, {}, {})).toMatchObject({ ok: true, needsForm: false })
  })
  it('a wrong type in a required field is an error', () => {
    expect(feedbackCheck([required], 'executive', lists, {}, { rating: 'great' }).ok).toBe(false)
  })
})

describe('currentPlace', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  it('resolves null without a geolocation API', async () => {
    vi.stubGlobal('navigator', {})
    await expect(currentPlace()).resolves.toBeNull()
  })
  it('resolves null when the user declines', async () => {
    vi.stubGlobal('navigator', { geolocation: { getCurrentPosition: (_ok: unknown, fail: () => void) => fail() } })
    await expect(currentPlace()).resolves.toBeNull()
  })
  it('rounds to 5 decimals and passes the timeout', async () => {
    const getCurrentPosition = vi.fn((ok: (position: { coords: { latitude: number; longitude: number } }) => void) => ok({ coords: { latitude: 12.9715987, longitude: 77.5945627 } }))
    vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } })
    await expect(currentPlace(1234)).resolves.toEqual({ lat: 12.9716, lng: 77.59456 })
    expect((getCurrentPosition.mock.calls[0] as unknown[])[2]).toMatchObject({ timeout: 1234 })
  })
})

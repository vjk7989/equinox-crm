import { describe, expect, it } from 'vitest'
import { deriveDay, istInstant, shiftWindow, summariseMonth, weekdayOf, type DeriveInput } from './attendanceLib'
import type { AttendanceDay, Shift } from './types'

const MIN = 60000
// Round-2 default: Mon-Sat 09:30-18:30, Sunday off, grace 15, half day from 4h, full day from 8h, 3 lates = half day.
const GENERAL: Shift = { id: 'general', name: 'General', start: '09:30', end: '18:30', graceMinutes: 15, halfDayMinutes: 240, fullDayMinutes: 480, weeklyOffs: [0], latesPerHalfDay: 3 }
const NIGHT: Shift = { ...GENERAL, id: 'night', start: '22:00', end: '06:00' }
const MON = '2026-12-14'
const SUN = '2026-12-20'
const at = (date: string, time: string, plusSeconds = 0) => istInstant(date, time) + plusSeconds * 1000
const input = (extra: Partial<DeriveInput> = {}): DeriveInput => ({ date: MON, shift: GENERAL, presence: null, leave: null, holiday: false, ...extra })
const seen = (from: string, to: string, date = MON) => ({ firstSeen: at(date, from), lastSeen: at(date, to) })

describe('IST helpers', () => {
  it('09:30 IST on 2026-12-14 is 04:00 UTC', () => {
    expect(new Date(istInstant(MON, '09:30')).toISOString()).toBe('2026-12-14T04:00:00.000Z')
  })

  it('00:00 IST is 18:30 UTC the previous day', () => {
    expect(new Date(istInstant('2027-01-01', '00:00')).toISOString()).toBe('2026-12-31T18:30:00.000Z')
  })

  it('weekdayOf: 2026-12-14 is Monday (1), 2026-12-20 is Sunday (0)', () => {
    expect([weekdayOf(MON), weekdayOf(SUN)]).toEqual([1, 0])
  })

  it('a 22:00-06:00 shift ends at 06:00 the next day', () => {
    const window = shiftWindow(MON, NIGHT)
    expect(new Date(window.start).toISOString()).toBe('2026-12-14T16:30:00.000Z')
    expect(new Date(window.end).toISOString()).toBe('2026-12-15T00:30:00.000Z')
    expect((window.end - window.start) / MIN).toBe(480)
  })

  it('a day shift ends on the same date', () => {
    const window = shiftWindow(MON, GENERAL)
    expect((window.end - window.start) / MIN).toBe(540)
  })
})

describe('deriveDay day types', () => {
  it('09:40-18:30 (530 min) -> present, paid 1, in/out recorded', () => {
    expect(deriveDay(input({ presence: seen('09:40', '18:30') }))).toEqual({ date: MON, status: 'present', minutes: 530, late: false, paid: 1, source: 'auto', in: at(MON, '09:40'), out: at(MON, '18:30') })
  })

  it('grace boundary: in at 09:45 (15 min) is on time', () => {
    const day = deriveDay(input({ presence: seen('09:45', '18:30') }))
    expect([day.status, day.late]).toEqual(['present', false])
  })

  it('grace boundary: in at 09:46 (16 min) is late, still paid 1', () => {
    const day = deriveDay(input({ presence: seen('09:46', '18:30') }))
    expect([day.status, day.late, day.paid]).toEqual(['late', true, 1])
  })

  it('one second past the grace window is late', () => {
    const day = deriveDay(input({ presence: { firstSeen: at(MON, '09:45', 1), lastSeen: at(MON, '18:30') } }))
    expect(day.late).toBe(true)
  })

  it('exactly 480 min is a full day; 479 min is a half day', () => {
    expect(deriveDay(input({ presence: seen('09:30', '17:30') })).status).toBe('present')
    const short = deriveDay(input({ presence: seen('09:30', '17:29') }))
    expect([short.status, short.paid, short.minutes]).toEqual(['half-day', 0.5, 479])
  })

  it('exactly 240 min (4h) is a half day, paid 0.5', () => {
    const day = deriveDay(input({ presence: seen('09:30', '13:30') }))
    expect([day.status, day.paid]).toEqual(['half-day', 0.5])
  })

  it('239 min (under 4h) is absent, paid 0', () => {
    const day = deriveDay(input({ presence: seen('09:30', '13:29') }))
    expect([day.status, day.paid, day.minutes]).toEqual(['absent', 0, 239])
  })

  it('a late half day keeps the late flag (it counts toward the 3-lates rule)', () => {
    const day = deriveDay(input({ presence: seen('11:00', '16:00') }))
    expect([day.status, day.late]).toEqual(['half-day', true])
  })

  it('no presence -> absent with no in/out', () => {
    const day = deriveDay(input())
    expect(day).toEqual({ date: MON, status: 'absent', minutes: 0, late: false, paid: 0, source: 'auto' })
  })

  it('first seen only -> absent, in recorded, no out, 0 min', () => {
    const day = deriveDay(input({ presence: { firstSeen: at(MON, '09:30') } }))
    expect(day.status).toBe('absent')
    expect(day.in).toBe(at(MON, '09:30'))
    expect('out' in day).toBe(false)
    expect(day.minutes).toBe(0)
  })

  it('last seen before first seen counts 0 minutes', () => {
    expect(deriveDay(input({ presence: { firstSeen: at(MON, '18:00'), lastSeen: at(MON, '09:00') } })).minutes).toBe(0)
  })

  it('Sunday is a paid weekly off even with presence and leave', () => {
    const day = deriveDay(input({ date: SUN, presence: seen('09:30', '18:30', SUN), leave: { half: false, paid: true } }))
    expect([day.status, day.paid]).toEqual(['weekly-off', 1])
  })

  it('a holiday is paid and beats leave', () => {
    const day = deriveDay(input({ holiday: true, leave: { half: false, paid: false } }))
    expect([day.status, day.paid]).toEqual(['holiday', 1])
  })

  it('full paid leave -> leave 1; unpaid -> leave 0', () => {
    expect(deriveDay(input({ leave: { half: false, paid: true } })).paid).toBe(1)
    const unpaid = deriveDay(input({ leave: { half: false, paid: false }, presence: seen('09:30', '18:30') }))
    expect([unpaid.status, unpaid.paid]).toEqual(['leave', 0])
  })

  it('half paid leave + 4h worked -> half-leave paid 1', () => {
    const day = deriveDay(input({ leave: { half: true, paid: true }, presence: seen('14:00', '18:00') }))
    expect([day.status, day.paid, day.minutes]).toEqual(['half-leave', 1, 240])
  })

  it('half paid leave + under 4h -> half-leave paid 0.5', () => {
    const day = deriveDay(input({ leave: { half: true, paid: true }, presence: seen('14:00', '17:59') }))
    expect([day.status, day.paid]).toEqual(['half-leave', 0.5])
  })

  it('half unpaid leave + 5h worked -> half-leave paid 0.5; nothing worked -> 0', () => {
    expect(deriveDay(input({ leave: { half: true, paid: false }, presence: seen('13:00', '18:00') })).paid).toBe(0.5)
    expect(deriveDay(input({ leave: { half: true, paid: false } })).paid).toBe(0)
  })
})

describe('deriveDay midnight shift (22:00-06:00)', () => {
  it('22:05 to 06:05 next day = 480 min -> present, not late', () => {
    const day = deriveDay(input({ shift: NIGHT, presence: { firstSeen: at(MON, '22:05'), lastSeen: at('2026-12-15', '06:05') } }))
    expect([day.status, day.minutes, day.late, day.date]).toEqual(['present', 480, false, MON])
  })

  it('22:16 is late; to 05:45 = 449 min -> late half day', () => {
    const day = deriveDay(input({ shift: NIGHT, presence: { firstSeen: at(MON, '22:16'), lastSeen: at('2026-12-15', '05:45') } }))
    expect([day.status, day.minutes, day.late]).toEqual(['half-day', 449, true])
  })

  it('arriving at 21:50 (before the start) is not late', () => {
    const day = deriveDay(input({ shift: NIGHT, presence: { firstSeen: at(MON, '21:50'), lastSeen: at('2026-12-15', '06:00') } }))
    expect([day.status, day.late]).toEqual(['present', false])
  })
})

describe('deriveDay keeps corrected and locked days', () => {
  const corrected: AttendanceDay = { date: MON, status: 'present', minutes: 0, late: false, paid: 1, source: 'hr', correction: { by: 'hr@sterlitee.com', at: 1, reason: 'Site visit' } }

  it('a corrected day is returned untouched even with contradicting presence', () => {
    expect(deriveDay(input({ existing: corrected, presence: null }))).toBe(corrected)
  })

  it('a locked day is returned untouched, even on a holiday', () => {
    const locked: AttendanceDay = { date: MON, status: 'absent', minutes: 0, late: false, paid: 0, source: 'auto', locked: true }
    expect(deriveDay(input({ existing: locked, holiday: true }))).toBe(locked)
  })

  it('an existing auto day without lock or correction is recomputed', () => {
    const stale: AttendanceDay = { date: MON, status: 'absent', minutes: 0, late: false, paid: 0, source: 'auto' }
    expect(deriveDay(input({ existing: stale, presence: seen('09:30', '18:30') })).status).toBe('present')
  })
})

describe('summariseMonth: LOP = calendar days - paid days', () => {
  const d = (status: AttendanceDay['status'], paid: number, late = false): AttendanceDay => ({ date: MON, status, minutes: 0, late, paid, source: 'auto' })
  const repeat = (n: number, make: () => AttendanceDay) => Array.from({ length: n }, make)

  it('30 days: 4 offs + 1 holiday + 20 present + 3 late + 1 half-day + 1 absent -> 28.5 paid - 0.5 for 3 lates = 28 paid, LOP 2', () => {
    const days = [...repeat(4, () => d('weekly-off', 1)), d('holiday', 1), ...repeat(20, () => d('present', 1)), ...repeat(3, () => d('late', 1, true)), d('half-day', 0.5), d('absent', 0)]
    expect(summariseMonth(days, GENERAL)).toEqual({ calendarDays: 30, paidDays: 28, lopDays: 2, presentDays: 23, halfDays: 1, absentDays: 1, leaveDays: 0, holidays: 1, weeklyOffs: 4, lateCount: 3, lateDeduction: 0.5 })
  })

  it.each([
    [2, 0],
    [3, 0.5],
    [5, 0.5],
    [6, 1],
  ])('%i lates -> %f day deducted', (lates, deduction) => {
    const days = [...repeat(lates, () => d('late', 1, true)), ...repeat(30 - lates, () => d('present', 1))]
    const summary = summariseMonth(days, GENERAL)
    expect(summary.lateDeduction).toBe(deduction)
    expect(summary.paidDays).toBe(30 - deduction)
    expect(summary.lopDays).toBe(deduction)
  })

  it('a late half day counts toward the lates; a late half-leave does not', () => {
    const days = [d('late', 1, true), d('late', 1, true), d('half-day', 0.5, true), d('half-leave', 1, true)]
    expect(summariseMonth(days, GENERAL).lateCount).toBe(3)
  })

  it('latesPerHalfDay 0 or missing turns the rule off', () => {
    const days = repeat(9, () => d('late', 1, true))
    expect(summariseMonth(days, { latesPerHalfDay: 0 }).lateDeduction).toBe(0)
    expect(summariseMonth(days, {}).paidDays).toBe(9)
  })

  it('unpaid leave and half-leave feed paid days and leave counts', () => {
    const days = [d('leave', 0), d('leave', 1), d('half-leave', 0.5)]
    const summary = summariseMonth(days, GENERAL)
    expect([summary.paidDays, summary.lopDays, summary.leaveDays, summary.halfDays]).toEqual([1.5, 1.5, 3, 1])
  })

  it('an empty month is all zeros', () => {
    expect(summariseMonth([], GENERAL)).toMatchObject({ calendarDays: 0, paidDays: 0, lopDays: 0, lateDeduction: 0 })
  })
})

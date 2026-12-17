import { describe, expect, it } from 'vitest'
import { effectiveNoticeDays, effectiveProbationDays, effectiveShift, effectiveShiftId } from './settingsLib'
import type { Shift } from './types'

const shift = (id: string): Shift => ({ id, name: id, start: '09:30', end: '18:30', graceMinutes: 15, halfDayMinutes: 240, fullDayMinutes: 480, weeklyOffs: [0], latesPerHalfDay: 3 })
const settings = { shifts: [shift('general'), shift('field'), shift('night')], defaultShiftId: 'general', roleShiftDefaults: { executive: 'field', accounts: 'missing' } as Record<string, string> }

describe('effectiveShiftId / effectiveShift: employee > role > default', () => {
  it('the employee shift wins over the role default', () => {
    expect(effectiveShiftId({ shiftId: 'night' }, 'executive', settings)).toBe('night')
  })

  it('the role default applies when the employee has none', () => {
    expect(effectiveShiftId({}, 'executive', settings)).toBe('field')
  })

  it('a blank employee shiftId (as the employee form stores it) inherits the role default', () => {
    expect(effectiveShiftId({ shiftId: '' }, 'executive', settings)).toBe('field')
  })

  it('the global default applies for an unmapped role or no role', () => {
    expect(effectiveShiftId({}, 'manager', settings)).toBe('general')
    expect(effectiveShiftId({}, undefined, settings)).toBe('general')
    expect(effectiveShiftId({}, '', settings)).toBe('general')
  })

  it('effectiveShift returns the shift object', () => {
    expect(effectiveShift({}, 'executive', settings)?.id).toBe('field')
  })

  it('an id pointing at a deleted shift falls back to the default shift', () => {
    expect(effectiveShift({ shiftId: 'deleted' }, undefined, settings)?.id).toBe('general')
    expect(effectiveShift({}, 'accounts', settings)?.id).toBe('general')
  })

  it('no shifts at all gives undefined', () => {
    expect(effectiveShift({}, undefined, { ...settings, shifts: [] })).toBeUndefined()
  })
})

describe('effectiveProbationDays', () => {
  it('180 by default; the employee override wins, including 0', () => {
    expect(effectiveProbationDays({}, { probationDays: 180 })).toBe(180)
    expect(effectiveProbationDays({ probationDays: 90 }, { probationDays: 180 })).toBe(90)
    expect(effectiveProbationDays({ probationDays: 0 }, { probationDays: 180 })).toBe(0)
  })
})

describe('effectiveNoticeDays: notice 30, 15 during probation', () => {
  const policy = { noticeDays: 30, probationNoticeDays: 15 }

  it.each([
    ['probation', 15],
    ['confirmed', 30],
    ['notice', 30],
    ['pre-joining', 30],
  ] as const)('%s -> %i days', (status, days) => {
    expect(effectiveNoticeDays({ status }, policy)).toBe(days)
  })

  it('the employee override wins even during probation, including 0', () => {
    expect(effectiveNoticeDays({ status: 'probation', noticeDays: 45 }, policy)).toBe(45)
    expect(effectiveNoticeDays({ status: 'confirmed', noticeDays: 0 }, policy)).toBe(0)
  })
})

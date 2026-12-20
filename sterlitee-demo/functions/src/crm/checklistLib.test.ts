import { describe, expect, it } from 'vitest'
import { addMonthsIst, checklistProgress, dlpEndsOn, warrantyEnds } from './checklistLib'

describe('checklistLib', () => {
  it('progress excludes hidden', () => {
    expect(checklistProgress([{ done: true }, { done: false }, { done: true, hidden: true }, { hidden: true }])).toEqual({ done: 1, total: 2, pct: 50 })
    expect(checklistProgress([])).toEqual({ done: 0, total: 0, pct: 0 })
  })
  it('month end clamps', () => {
    expect(addMonthsIst('2027-01-31', 1)).toBe('2027-02-28')
    expect(addMonthsIst('2028-01-31', 1)).toBe('2028-02-29')
    expect(addMonthsIst('2026-12-31', 12)).toBe('2027-12-31')
    expect(addMonthsIst('2026-11-30', 3)).toBe('2027-02-28')
  })
  it('uses IST day, not UTC', () => {
    // 2026-12-31T20:00Z is 1 Jan 2027 01:30 IST
    expect(dlpEndsOn('2026-12-31T20:00:00.000Z', 12)).toBe('2028-01-01')
    expect(dlpEndsOn(new Date('2026-12-31T10:00:00.000Z'), 1)).toBe('2027-01-31')
  })
  it('warranty per item', () => {
    expect(warrantyEnds([{ id: 'paint', warrantyMonths: 12 }, { id: 'none' }, { id: 'wp', warrantyMonths: 60 }], '2026-08-31')).toEqual({ paint: '2027-08-31', wp: '2031-08-31' })
  })
  it('rejects invalid', () => {
    expect(() => addMonthsIst('xx', 1)).toThrow()
  })
})

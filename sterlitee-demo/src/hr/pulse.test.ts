import { describe, expect, it } from 'vitest'
import { addDaysTo, outOn, type LeaveRequestLike } from './pulse'

const leave = (email: string, from: string, to: string, extra: Partial<LeaveRequestLike> = {}, halfDay = false): LeaveRequestLike => ({ type: 'leave', status: 'approved', employeeEmail: email, payload: { from, to, halfDay }, ...extra })

describe('outOn (who is out in a window)', () => {
  const WEEK = ['2026-12-14', '2026-12-20'] as const

  it('lists approved leave overlapping the window, email lower-cased, soonest first', () => {
    const result = outOn([leave('B@Sterlitee.com', '2026-12-18', '2026-12-19'), leave('a@sterlitee.com', '2026-12-10', '2026-12-14')], ...WEEK)
    expect(result).toEqual([
      { email: 'a@sterlitee.com', from: '2026-12-10', to: '2026-12-14', halfDay: false },
      { email: 'b@sterlitee.com', from: '2026-12-18', to: '2026-12-19', halfDay: false },
    ])
  })

  it('touching either edge counts; ending the day before or starting the day after does not', () => {
    const requests = [leave('edge1@x.com', '2026-12-20', '2026-12-22'), leave('before@x.com', '2026-12-10', '2026-12-13'), leave('after@x.com', '2026-12-21', '2026-12-22')]
    expect(outOn(requests, ...WEEK).map(item => item.email)).toEqual(['edge1@x.com'])
  })

  it('leave spanning the whole window counts', () => {
    expect(outOn([leave('long@x.com', '2026-12-01', '2026-12-31')], ...WEEK)).toHaveLength(1)
  })

  it('pending and rejected leave, and non-leave requests, are left out', () => {
    const requests = [leave('p@x.com', '2026-12-15', '2026-12-15', { status: 'pending' }), leave('r@x.com', '2026-12-15', '2026-12-15', { status: 'rejected' }), leave('c@x.com', '2026-12-15', '2026-12-15', { type: 'compoff' })]
    expect(outOn(requests, ...WEEK)).toEqual([])
  })

  it('missing dates are left out', () => {
    expect(outOn([{ type: 'leave', status: 'approved', employeeEmail: 'x@x.com', payload: { from: '2026-12-15' } }], ...WEEK)).toEqual([])
  })

  it('half day is reported', () => {
    expect(outOn([leave('h@x.com', '2026-12-15', '2026-12-15', {}, true)], ...WEEK)[0].halfDay).toBe(true)
  })

  it('a single-day window (today)', () => {
    expect(outOn([leave('t@x.com', '2026-12-17', '2026-12-17')], '2026-12-17', '2026-12-17')).toHaveLength(1)
  })

  it('nothing -> []', () => {
    expect(outOn([], ...WEEK)).toEqual([])
  })
})

describe('addDaysTo', () => {
  it('crosses month, year and leap day', () => {
    expect(addDaysTo('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDaysTo('2028-02-28', 1)).toBe('2028-02-29')
    expect(addDaysTo('2026-12-17', -17)).toBe('2026-11-30')
  })
})

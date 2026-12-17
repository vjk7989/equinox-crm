import { describe, expect, it } from 'vitest'
import { COMPOFF_ID, balance, checkLeaveRequest, countLeaveDays, leaveAvailable, withCompOff, type LeaveRequestLike } from './leaveLib'
import type { LeaveType } from './types'

// Round-2 defaults: CL 12 + SL 12 monthly, no carry; EL 15 monthly, carry cap 30, encashable.
const CL: LeaveType = { id: 'casual', name: 'Casual leave', perYear: 12, accrual: 'monthly', carryForwardCap: 0, paid: true }
const SL: LeaveType = { id: 'sick', name: 'Sick leave', perYear: 12, accrual: 'monthly', carryForwardCap: 0, paid: true }
const EL: LeaveType = { id: 'earned', name: 'Earned leave', perYear: 15, accrual: 'monthly', carryForwardCap: 30, paid: true, encashable: true }
const SUNDAY = [0]

describe('countLeaveDays (Sunday off + holidays)', () => {
  it('Mon 2026-12-14 to Sun 12-20 = 7 dates - 1 Sunday = 6 days', () => {
    expect(countLeaveDays('2026-12-14', '2026-12-20', false, SUNDAY, [])).toBe(6)
  })

  it('same week with a Wednesday holiday = 5 days', () => {
    expect(countLeaveDays('2026-12-14', '2026-12-20', false, SUNDAY, ['2026-12-16'])).toBe(5)
  })

  it('across the year end with the 1 Jan holiday: 2026-12-28 to 2027-01-03 = 7 - Sunday - holiday = 5', () => {
    expect(countLeaveDays('2026-12-28', '2027-01-03', false, SUNDAY, ['2027-01-01'])).toBe(5)
  })

  it('a holiday outside the range does not reduce the count', () => {
    expect(countLeaveDays('2026-12-14', '2026-12-15', false, SUNDAY, ['2026-12-25'])).toBe(2)
  })

  it('a single working day = 1; half day = 0.5', () => {
    expect(countLeaveDays('2026-12-14', '2026-12-14', false, SUNDAY, [])).toBe(1)
    expect(countLeaveDays('2026-12-14', '2026-12-14', true, SUNDAY, [])).toBe(0.5)
  })

  it('a half day on a Sunday or holiday = 0', () => {
    expect(countLeaveDays('2026-12-20', '2026-12-20', true, SUNDAY, [])).toBe(0)
    expect(countLeaveDays('2026-12-16', '2026-12-16', true, SUNDAY, ['2026-12-16'])).toBe(0)
  })

  it('halfDay over a multi-day range is ignored (full count)', () => {
    expect(countLeaveDays('2026-12-14', '2026-12-16', true, SUNDAY, [])).toBe(3)
  })

  it('to before from = 0', () => {
    expect(countLeaveDays('2026-12-16', '2026-12-14', false, SUNDAY, [])).toBe(0)
  })

  it('no weekly offs counts every date; Sat+Sun off counts 5 in a week', () => {
    expect(countLeaveDays('2026-12-14', '2026-12-20', false, [], [])).toBe(7)
    expect(countLeaveDays('2026-12-14', '2026-12-20', false, [0, 6], [])).toBe(5)
  })

  it('a range across a leap day: 2028-02-28 to 2028-03-01 = 3 dates', () => {
    expect(countLeaveDays('2028-02-28', '2028-03-01', false, [], [])).toBe(3)
  })
})

describe('balance: monthly accrual', () => {
  it('CL 12/yr, joined last year, as of March = 3 days', () => {
    expect(balance(CL, '2025-06-01', '2026-03-10', 0, 0)).toEqual({ opening: 0, carried: 0, accrued: 3, taken: 0, balance: 3 })
  })

  it('SL 12/yr as of December = 12', () => {
    expect(balance(SL, '2020-01-01', '2026-12-31', 0, 0).accrued).toBe(12)
  })

  it('EL 15/yr as of March = 3.75 (1.25 a month)', () => {
    expect(balance(EL, '2024-01-01', '2026-03-01', 0, 0).accrued).toBe(3.75)
  })

  it('EL 15/yr as of 1 Jan = 1.25 (credited at the start of the month)', () => {
    expect(balance(EL, '2024-01-01', '2026-01-01', 0, 0).accrued).toBe(1.25)
  })

  it('joining on the 15th earns that month: joined 2026-02-15, as of March = 2', () => {
    expect(balance(CL, '2026-02-15', '2026-03-01', 0, 0).accrued).toBe(2)
  })

  it('joining on the 16th does not: joined 2026-02-16, as of March = 1', () => {
    expect(balance(CL, '2026-02-16', '2026-03-01', 0, 0).accrued).toBe(1)
  })

  it('joined on the 16th of the as-of month = 0 so far', () => {
    expect(balance(CL, '2026-03-16', '2026-03-20', 0, 0).accrued).toBe(0)
  })

  it('joining in a later year = 0', () => {
    expect(balance(CL, '2027-01-01', '2026-12-31', 0, 0).accrued).toBe(0)
  })

  it('yearly type credits the pro-rata year at once: 12/yr joined 2026-07-10 -> 6 from July; before July -> 0', () => {
    const yearly: LeaveType = { ...CL, accrual: 'yearly' }
    expect(balance(yearly, '2026-07-10', '2026-08-01', 0, 0).accrued).toBe(6)
    expect(balance(yearly, '2026-07-10', '2026-06-30', 0, 0).accrued).toBe(0)
    expect(balance(yearly, '2020-01-01', '2026-01-01', 0, 0).accrued).toBe(12)
  })
})

describe('balance: carry forward and taken', () => {
  it('EL carry is capped at 30: opening 42 -> carried 30', () => {
    expect(balance(EL, '2020-01-01', '2026-01-01', 0, 42)).toMatchObject({ opening: 42, carried: 30, balance: 31.25 })
  })

  it('EL opening at or under the cap carries in full', () => {
    expect(balance(EL, '2020-01-01', '2026-01-01', 0, 30).carried).toBe(30)
    expect(balance(EL, '2020-01-01', '2026-01-01', 0, 12).carried).toBe(12)
  })

  it('CL and SL do not carry forward', () => {
    expect(balance(CL, '2020-01-01', '2026-01-01', 0, 5).carried).toBe(0)
    expect(balance(SL, '2020-01-01', '2026-01-01', 0, 5).carried).toBe(0)
  })

  it('a negative opening carries 0', () => {
    expect(balance(EL, '2020-01-01', '2026-01-01', 0, -3).carried).toBe(0)
  })

  it('taken is subtracted; over-use goes negative: CL as of March 3 - 4 taken = -1', () => {
    expect(balance(CL, '2020-01-01', '2026-03-01', 4, 0).balance).toBe(-1)
  })
})

describe('checkLeaveRequest', () => {
  it('within balance is ok, including exactly the balance', () => {
    expect(checkLeaveRequest(CL, 3, 2)).toEqual({ ok: true })
    expect(checkLeaveRequest(CL, 3, 3)).toEqual({ ok: true })
  })

  it('over balance is rejected with the amount available', () => {
    expect(checkLeaveRequest(CL, 2.5, 3)).toEqual({ ok: false, error: 'Only 2.5 days of Casual leave available' })
    expect(checkLeaveRequest(EL, 1, 1.5)).toEqual({ ok: false, error: 'Only 1 day of Earned leave available' })
    expect(checkLeaveRequest(SL, 0, 0.5)).toEqual({ ok: false, error: 'Only 0 days of Sick leave available' })
  })

  it('zero or no working days is rejected', () => {
    expect(checkLeaveRequest(CL, 10, 0)).toEqual({ ok: false, error: 'The selected dates have no working days' })
    expect(checkLeaveRequest(CL, 10, Number.NaN)).toEqual({ ok: false, error: 'The selected dates have no working days' })
  })

  it('unpaid leave is not limited by balance', () => {
    expect(checkLeaveRequest({ ...CL, id: 'lop', name: 'Leave without pay', paid: false }, 0, 5)).toEqual({ ok: true })
  })
})

describe('withCompOff', () => {
  it('adds the built-in comp-off type once, at the end, usable in probation', () => {
    const types = withCompOff([CL, SL, EL])
    expect(types.map(type => type.id)).toEqual(['casual', 'sick', 'earned', 'compoff'])
    expect(types[3]).toEqual({ id: COMPOFF_ID, name: 'Comp-off', perYear: 0, accrual: 'yearly', carryForwardCap: 0, paid: true, probationAllowed: true })
  })

  it('is idempotent and keeps an admin-defined comp-off type as is', () => {
    expect(withCompOff(withCompOff([CL]))).toHaveLength(2)
    const own = { ...CL, id: 'compoff', name: 'Comp off (own)' }
    expect(withCompOff([own])).toEqual([own])
  })

  it('an empty list gets just comp-off', () => {
    expect(withCompOff([]).map(type => type.id)).toEqual(['compoff'])
  })
})

describe('leaveAvailable: normal types carry forward year by year', () => {
  const leave = (typeId: string, from: string, days: number, status = 'approved'): LeaveRequestLike => ({ type: 'leave', status, payload: { leaveTypeId: typeId, from, days } })

  it('EL joined 2024-01-01, nothing taken: 2024 closes 15, 2025 closes 30 (cap), 2026 March = 30 + 3.75 = 33.75', () => {
    expect(leaveAvailable(EL, { joinDate: '2024-01-01' }, [], '2026-03-01')).toEqual({ opening: 30, carried: 30, accrued: 3.75, taken: 0, balance: 33.75 })
  })

  it('second year: EL joined 2025-01-01, as of 2026-03 carries 15 -> 18.75', () => {
    expect(leaveAvailable(EL, { joinDate: '2025-01-01' }, [], '2026-03-01').balance).toBe(18.75)
  })

  it('third year with 10 days taken in 2025: 2025 closes 15 + 15 - 10 = 20 -> 2026 March 23.75', () => {
    expect(leaveAvailable(EL, { joinDate: '2024-01-01' }, [leave('earned', '2025-06-02', 10)], '2026-03-01').balance).toBe(23.75)
  })

  it('a mid-year join after the 15th accrues from the next month: joined 2025-07-20 -> 5 months x 1.25 = 6.25 carried', () => {
    expect(leaveAvailable(EL, { joinDate: '2025-07-20' }, [], '2026-01-01')).toMatchObject({ carried: 6.25, balance: 7.5 })
  })

  it('CL never carries: as of March 3 - 1 pending = 2', () => {
    const result = leaveAvailable(CL, { joinDate: '2020-01-01' }, [leave('casual', '2025-03-01', 1), leave('casual', '2026-02-02', 1, 'pending')], '2026-03-01')
    expect(result).toMatchObject({ carried: 0, taken: 1, balance: 2 })
  })

  it('rejected requests and other leave types are not counted', () => {
    const result = leaveAvailable(CL, { joinDate: '2020-01-01' }, [leave('casual', '2026-01-05', 2, 'rejected'), leave('sick', '2026-01-05', 2), { type: 'advance', status: 'approved', payload: { leaveTypeId: 'casual', from: '2026-01-05', days: 5 } }], '2026-03-01')
    expect(result.balance).toBe(3)
  })

  it('joining this year has no carry', () => {
    expect(leaveAvailable(EL, { joinDate: '2026-01-01' }, [], '2026-03-01').carried).toBe(0)
  })
})

describe('leaveAvailable: comp-off credits', () => {
  const COMPOFF = withCompOff([])[0]
  const claim = (date: string, status = 'approved', halfDay = false): LeaveRequestLike => ({ type: 'compoff', status, payload: { date, halfDay } })
  const used = (from: string, days: number, status = 'approved'): LeaveRequestLike => ({ type: 'leave', status, payload: { leaveTypeId: 'compoff', from, days } })
  const emp = { joinDate: '2024-01-01' }

  it('approved claims credit 1, or 0.5 for a half day; pending and rejected claims credit nothing', () => {
    const result = leaveAvailable(COMPOFF, emp, [claim('2026-11-01'), claim('2026-11-08', 'approved', true), claim('2026-11-15', 'pending'), claim('2026-11-22', 'rejected')], '2026-12-01')
    expect(result).toEqual({ opening: 0, carried: 0, accrued: 1.5, taken: 0, balance: 1.5 })
  })

  it('a claim without a worked date is ignored', () => {
    expect(leaveAvailable(COMPOFF, emp, [{ type: 'compoff', status: 'approved', payload: {} }], '2026-12-01').balance).toBe(0)
  })

  it('comp-off leave taken or pending is subtracted; rejected is not', () => {
    const result = leaveAvailable(COMPOFF, emp, [claim('2026-11-01'), claim('2026-11-08'), used('2026-11-20', 1), used('2026-11-27', 0.5, 'pending'), used('2026-11-28', 1, 'rejected')], '2026-12-01')
    expect(result).toMatchObject({ accrued: 2, taken: 1.5, balance: 0.5 })
  })

  it('expiryDays 30: a credit for 2026-01-01 is usable on 01-31 and lapses on 02-01', () => {
    expect(leaveAvailable(COMPOFF, emp, [claim('2026-01-01')], '2026-01-31', { expiryDays: 30 }).balance).toBe(1)
    expect(leaveAvailable(COMPOFF, emp, [claim('2026-01-01')], '2026-02-01', { expiryDays: 30 }).balance).toBe(0)
  })

  it('expiryDays 0 or missing means credits never lapse', () => {
    expect(leaveAvailable(COMPOFF, emp, [claim('2020-01-01')], '2026-12-01', { expiryDays: 0 }).balance).toBe(1)
    expect(leaveAvailable(COMPOFF, emp, [claim('2020-01-01')], '2026-12-01').balance).toBe(1)
  })

  // Credit A (5 Jan) was used on 10 Jan; credit B (20 Feb) is still fresh on 1 Mar. A lapsing after it was spent must not eat B.
  it('a credit that was already used does not lapse again: used A + fresh B -> 1 available', () => {
    const requests = [claim('2026-01-05'), used('2026-01-10', 1), claim('2026-02-20')]
    expect(leaveAvailable(COMPOFF, emp, requests, '2026-03-01', { expiryDays: 30 }).balance).toBe(1)
  })
})

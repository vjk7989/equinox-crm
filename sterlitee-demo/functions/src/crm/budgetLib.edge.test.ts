import { describe, expect, it } from 'vitest'
import { budgetVsActual, overBudgetCheck, periodKey, type Budget, type BudgetBill } from './budgetLib'

const K = { entityId: 'e1', projectId: 'p1', departmentId: 'd1', headId: 'h1' }
const bud = (amountPaise: number, key = '2026-27', over: Partial<Budget> = {}): Budget => ({ ...K, periodKey: key, amountPaise, ...over })
const bill = (taxablePaise: number, billDate = '2026-12-01', over: Partial<BudgetBill> = {}): BudgetBill => ({ ...K, billDate, taxablePaise, ...over })

describe('budgetLib edge: periodKey at IST boundaries', () => {
  it('31 Mar 18:29:59Z is still 31 Mar IST (old year, Q4, March)', () => {
    const t = '2027-03-31T18:29:59Z'
    expect([periodKey(t, 'year'), periodKey(t, 'quarter'), periodKey(t, 'month')]).toEqual(['2026-27', '2026-27-Q4', '2027-03'])
  })
  it('31 Mar 18:30Z is 1 Apr IST (new year, Q1, April)', () => {
    const t = '2027-03-31T18:30:00Z'
    expect([periodKey(t, 'year'), periodKey(t, 'quarter'), periodKey(t, 'month')]).toEqual(['2027-28', '2027-28-Q1', '2027-04'])
  })
  it('accepts Date and epoch ms the same way', () => {
    const ms = Date.parse('2027-03-31T18:30:00Z')
    expect(periodKey(ms, 'year')).toBe('2027-28')
    expect(periodKey(new Date(ms - 1), 'year')).toBe('2026-27')
  })
  it('a date-time without an offset is read as IST', () => {
    expect(periodKey('2027-03-31T23:59', 'month')).toBe('2027-03')
    expect(periodKey('2027-04-01 00:00', 'quarter')).toBe('2027-28-Q1')
  })
  it.each([
    ['2026-04-01', 'Q1'], ['2026-06-30', 'Q1'], ['2026-07-01', 'Q2'], ['2026-09-30', 'Q2'],
    ['2026-10-01', 'Q3'], ['2026-12-31', 'Q3'], ['2027-01-01', 'Q4'], ['2027-03-31', 'Q4'],
  ])('%s is %s of 2026-27', (d, q) => {
    expect(periodKey(d, 'quarter')).toBe(`2026-27-${q}`)
  })
  it('month keys are zero-padded YYYY-MM', () => {
    expect(periodKey('2027-01-05', 'month')).toBe('2027-01')
    expect(periodKey('2026-12-31', 'month')).toBe('2026-12')
  })
  it('the century rollover FY label', () => {
    expect(periodKey('2099-06-01', 'year')).toBe('2099-00')
  })
  it('malformed dates are rejected', () => {
    expect(() => periodKey('2027-02-29', 'year')).toThrow()
    expect(() => periodKey('2026-13-01', 'month')).toThrow()
    expect(() => periodKey('not a date', 'quarter')).toThrow()
    expect(() => periodKey(NaN, 'year')).toThrow()
  })
})

describe('budgetLib edge: budgetVsActual', () => {
  it('exactly at budget: remaining 0, used 10000 bp', () => {
    const [r] = budgetVsActual([bud(1_000_000)], [bill(1_000_000)], 'year')
    expect(r).toMatchObject({ budgetPaise: 1_000_000, actualPaise: 1_000_000, remainingPaise: 0, usedBp: 10_000, unbudgeted: false })
  })
  it('1 paisa over: remaining -1', () => {
    const [r] = budgetVsActual([bud(1_000_000)], [bill(1_000_001)], 'year')
    expect(r.remainingPaise).toBe(-1)
    expect(r.usedBp).toBe(10_000)
  })
  it('cancelled bills are excluded, even with bad amounts', () => {
    const [r] = budgetVsActual([bud(100)], [bill(50), bill(999, '2026-12-01', { status: 'cancelled' }), bill(-5 as number, '2026-12-01', { status: 'cancelled' })], 'year')
    expect(r.actualPaise).toBe(50)
  })
  it('a bill on 31 Mar 18:30Z counts in the next year', () => {
    const rows = budgetVsActual([bud(100, '2026-27'), bud(100, '2027-28')], [bill(40, '2027-03-31T18:30:00Z'), bill(10, '2027-03-31T18:29:00Z')], 'year')
    expect(rows.map((r) => [r.periodKey, r.actualPaise])).toEqual([['2026-27', 10], ['2027-28', 40]])
  })
  it('a bill with no matching budget line shows as unbudgeted', () => {
    const rows = budgetVsActual([bud(100)], [bill(30, '2026-12-01', { headId: 'h2' })], 'year')
    const u = rows.find((r) => r.headId === 'h2')!
    expect(u).toMatchObject({ unbudgeted: true, budgetPaise: 0, actualPaise: 30, remainingPaise: -30, usedBp: 0 })
  })
  it('two budget lines on the same slot add up (revision rows)', () => {
    const [r] = budgetVsActual([bud(100), bud(50)], [], 'year')
    expect(r.budgetPaise).toBe(150)
  })
  it('a zero budget is budgeted, used bp stays 0 (no divide by zero)', () => {
    const [r] = budgetVsActual([bud(0)], [bill(10)], 'year')
    expect(r).toMatchObject({ unbudgeted: false, usedBp: 0, remainingPaise: -10 })
  })
  it('each key dimension separates rows', () => {
    const rows = budgetVsActual([], [bill(1), bill(1, '2026-12-01', { entityId: 'e2' }), bill(1, '2026-12-01', { projectId: 'p2' }), bill(1, '2026-12-01', { departmentId: 'd2' })], 'year')
    expect(rows).toHaveLength(4)
  })
  it('empty input gives no rows', () => {
    expect(budgetVsActual([], [], 'month')).toEqual([])
  })
  it('rejects negative / fractional budget and active bill amounts', () => {
    expect(() => budgetVsActual([bud(-1)], [], 'year')).toThrow()
    expect(() => budgetVsActual([bud(1.5)], [], 'year')).toThrow()
    expect(() => budgetVsActual([], [bill(-1)], 'year')).toThrow()
    expect(() => budgetVsActual([], [bill(NaN)], 'year')).toThrow()
  })
  it('usedBp rounds', () => {
    const [r] = budgetVsActual([bud(3)], [bill(1)], 'year')
    expect(r.usedBp).toBe(3333)
  })
})

describe('budgetLib edge: overBudgetCheck', () => {
  it('exactly at budget is ok', () => {
    expect(overBudgetCheck([bud(1000)], [bill(600)], bill(400), 'year', 'block')).toMatchObject({ result: 'ok', afterPaise: 1000, actualPaise: 600 })
  })
  it.each(['flag', 'approval', 'block'] as const)('1 paisa over returns the admin mode %s', (mode) => {
    expect(overBudgetCheck([bud(1000)], [bill(600)], bill(401), 'year', mode).result).toBe(mode)
  })
  it('rejected bills do not count, in the grid or in the check', () => {
    expect(budgetVsActual([bud(1000)], [bill(400), bill(300, '2026-12-01', { status: 'rejected' })], 'year')[0].actualPaise).toBe(400)
    expect(overBudgetCheck([bud(1000)], [bill(600, '2026-12-01', { status: 'rejected' })], bill(1000), 'year', 'block')).toMatchObject({ result: 'ok', actualPaise: 0 })
  })
  it('pending-approval bills still count as spend', () => {
    expect(budgetVsActual([bud(1000)], [bill(400, '2026-12-01', { status: 'pending-approval' })], 'year')[0].actualPaise).toBe(400)
  })
  it('cancelled bills do not count', () => {
    expect(overBudgetCheck([bud(1000)], [bill(600, '2026-12-01', { status: 'cancelled' })], bill(1000), 'year', 'block')).toMatchObject({ result: 'ok', actualPaise: 0 })
  })
  it('editing a bill: excludeBillId drops its old amount', () => {
    const existing = [bill(800, '2026-12-01', { id: 'x' }), bill(100, '2026-12-01', { id: 'y' })]
    const edited = bill(900, '2026-12-01', { id: 'x' })
    expect(overBudgetCheck([bud(1000)], existing, edited, 'year', 'block', 'x')).toMatchObject({ result: 'ok', actualPaise: 100, afterPaise: 1000 })
    expect(overBudgetCheck([bud(1000)], existing, edited, 'year', 'block').result).toBe('block')
  })
  it('excludeBillId that matches nothing changes nothing', () => {
    expect(overBudgetCheck([bud(1000)], [bill(600, '2026-12-01', { id: 'a' })], bill(401), 'year', 'flag', 'zzz').result).toBe('flag')
  })
  it('no budget line: ok and unbudgeted, however large', () => {
    expect(overBudgetCheck([], [bill(10 ** 12)], bill(10 ** 12), 'year', 'block')).toMatchObject({ result: 'ok', unbudgeted: true, budgetPaise: 0 })
  })
  it('a budget for another head or period does not apply', () => {
    expect(overBudgetCheck([bud(1, '2026-27', { headId: 'h2' }), bud(1, '2025-26')], [], bill(5), 'year', 'block')).toMatchObject({ result: 'ok', unbudgeted: true })
  })
  it('quarter and month periods use the bill IST date', () => {
    expect(overBudgetCheck([bud(100, '2027-28-Q1')], [], bill(101, '2027-03-31T18:30:00Z'), 'quarter', 'block').result).toBe('block')
    expect(overBudgetCheck([bud(100, '2027-28-Q1')], [], bill(101, '2027-03-31T18:29:00Z'), 'quarter', 'block').unbudgeted).toBe(true)
    expect(overBudgetCheck([bud(100, '2026-12')], [bill(60, '2026-11-30')], bill(50, '2026-12-01'), 'month', 'flag').result).toBe('ok')
  })
  it('zero-amount bill against a zero budget is ok; 1 paisa is over', () => {
    expect(overBudgetCheck([bud(0)], [], bill(0), 'year', 'block').result).toBe('ok')
    expect(overBudgetCheck([bud(0)], [], bill(1), 'year', 'block').result).toBe('block')
  })
  it('rejects a negative or fractional bill amount', () => {
    expect(() => overBudgetCheck([bud(1)], [], bill(-1), 'year', 'flag')).toThrow()
    expect(() => overBudgetCheck([bud(1)], [], bill(0.5), 'year', 'flag')).toThrow()
  })
})

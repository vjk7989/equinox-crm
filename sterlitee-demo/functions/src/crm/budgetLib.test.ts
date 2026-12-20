import { describe, expect, it } from 'vitest'
import { budgetDocId, budgetVsActual, overBudgetCheck, periodKey, type Budget, type BudgetBill } from './budgetLib'

const K = { entityId: 'e1', projectId: 'p1', departmentId: 'd1', headId: 'h1' }
const bud = (amountPaise: number, key = '2026-27', over: Partial<Budget> = {}): Budget => ({ ...K, periodKey: key, amountPaise, ...over })
const bill = (taxablePaise: number, billDate = '2026-12-01', over: Partial<BudgetBill> = {}): BudgetBill => ({ ...K, billDate, taxablePaise, ...over })

describe('budgetLib', () => {
  it('periodKey uses the April financial year', () => {
    expect(periodKey('2026-04-01', 'year')).toBe('2026-27')
    expect(periodKey('2027-03-31', 'year')).toBe('2026-27')
    expect(periodKey('2026-04-01', 'quarter')).toBe('2026-27-Q1')
    expect(periodKey('2026-09-30', 'quarter')).toBe('2026-27-Q2')
    expect(periodKey('2026-12-21', 'quarter')).toBe('2026-27-Q3')
    expect(periodKey('2027-01-01', 'quarter')).toBe('2026-27-Q4')
    expect(periodKey('2027-03-31', 'quarter')).toBe('2026-27-Q4')
    expect(periodKey('2026-12-21', 'month')).toBe('2026-12')
  })
  it('periodKey reads an instant in IST', () => {
    expect(periodKey('2027-03-31T20:00:00Z', 'year')).toBe('2027-28') // 1 Apr 01:30 IST
    expect(periodKey('2027-03-31T10:00:00Z', 'year')).toBe('2026-27')
  })
  it('budgetDocId is deterministic', () => {
    expect(budgetDocId(K, '2026-27')).toBe('e1_p1_d1_h1_2026-27')
  })
  it('budgetVsActual: actual by line, cancelled excluded, % used', () => {
    const rows = budgetVsActual([bud(1_000_000)], [bill(250_000), bill(100_000, '2027-02-01'), bill(900_000, '2026-12-02', { status: 'cancelled' }), bill(50_000, '2025-12-01')], 'year')
    expect(rows).toHaveLength(2)
    const r = rows.find((x) => x.periodKey === '2026-27')!
    expect(r).toMatchObject({ budgetPaise: 1_000_000, actualPaise: 350_000, remainingPaise: 650_000, usedBp: 3500, unbudgeted: false })
    expect(rows.find((x) => x.periodKey === '2025-26')).toMatchObject({ budgetPaise: 0, actualPaise: 50_000, unbudgeted: true, usedBp: 0 })
  })
  it('budgetVsActual separates entity, project, department and head', () => {
    const rows = budgetVsActual([bud(100), bud(100, '2026-27', { headId: 'h2' })], [bill(10), bill(20, '2026-12-01', { departmentId: 'd2' }), bill(30, '2026-12-01', { projectId: 'p2' }), bill(40, '2026-12-01', { entityId: 'e2' })], 'year')
    expect(rows).toHaveLength(5)
    expect(rows.find((x) => x.headId === 'h1' && x.departmentId === 'd1' && x.projectId === 'p1' && x.entityId === 'e1')!.actualPaise).toBe(10)
  })
  it('budgetVsActual: over budget goes negative remaining', () => {
    const [r] = budgetVsActual([bud(100)], [bill(150)], 'year')
    expect(r.remainingPaise).toBe(-50)
    expect(r.usedBp).toBe(15_000)
  })
  it('budgetVsActual by quarter and month', () => {
    const rows = budgetVsActual([bud(100, '2026-27-Q3')], [bill(40, '2026-10-01'), bill(10, '2026-12-31'), bill(5, '2027-01-01')], 'quarter')
    expect(rows.map((r) => [r.periodKey, r.actualPaise])).toEqual([['2026-27-Q3', 50], ['2026-27-Q4', 5]])
  })
  it('rejects non-integer or negative money', () => {
    expect(() => budgetVsActual([bud(1.5)], [], 'year')).toThrow()
    expect(() => budgetVsActual([], [bill(-1)], 'year')).toThrow()
    expect(() => overBudgetCheck([], [], bill(1.5), 'year', 'flag')).toThrow()
  })
  it('overBudgetCheck: ok within budget, exactly at budget is ok', () => {
    expect(overBudgetCheck([bud(1000)], [bill(400)], bill(600), 'year', 'block')).toMatchObject({ result: 'ok', afterPaise: 1000, budgetPaise: 1000, actualPaise: 400 })
  })
  it('overBudgetCheck: returns the admin mode when over', () => {
    for (const mode of ['flag', 'approval', 'block'] as const) {
      expect(overBudgetCheck([bud(1000)], [bill(400)], bill(601), 'year', mode).result).toBe(mode)
    }
  })
  it('overBudgetCheck: no budget is ok but unbudgeted', () => {
    expect(overBudgetCheck([], [bill(400)], bill(5000), 'year', 'block')).toMatchObject({ result: 'ok', unbudgeted: true, afterPaise: 5400 })
    expect(overBudgetCheck([bud(1000, '2025-26')], [], bill(5000), 'year', 'block').unbudgeted).toBe(true)
  })
  it('overBudgetCheck ignores cancelled bills and can exclude the bill being edited', () => {
    expect(overBudgetCheck([bud(1000)], [bill(900, '2026-12-01', { status: 'cancelled' })], bill(1000), 'year', 'block').result).toBe('ok')
    expect(overBudgetCheck([bud(1000)], [bill(900, '2026-12-01', { id: 'b1' })], bill(1000), 'year', 'block', 'b1').result).toBe('ok')
    expect(overBudgetCheck([bud(1000)], [bill(900, '2026-12-01', { id: 'b1' })], bill(1000), 'year', 'block').result).toBe('block')
  })
  it('overBudgetCheck: other departments do not count', () => {
    expect(overBudgetCheck([bud(1000)], [bill(900, '2026-12-01', { departmentId: 'd2' })], bill(1000), 'year', 'block').result).toBe('ok')
  })
})

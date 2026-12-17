import { describe, expect, it } from 'vitest'
import { GRATUITY_CAP, gratuityYears, settle, type FnfInput } from './fnfLib'

const BASE: FnfInput = {
  lastWorkingDay: '2025-06-20', joinDate: '2019-04-01', monthlyGross: 52000, lastBasic: 26000, paidDays: 20, calendarDays: 30,
  encashableLeaveDays: 12, pendingReimbursements: 3000, outstandingAdvances: 10000, noticeShortfallDays: 5, assetRecoveries: 2500,
}
const amount = (lines: { name: string; amount: number }[], name: string) => lines.find(line => line.name === name)?.amount

describe('gratuityYears (payable from 5 completed years; a part year over 6 months counts as a year)', () => {
  it('4y 11m 21d -> 0 (under 5 years)', () => {
    expect(gratuityYears('2021-01-10', '2025-12-31')).toBe(0)
  })

  it('one day short of 5 years -> 0; exactly 5 years -> 5', () => {
    expect(gratuityYears('2020-01-10', '2025-01-09')).toBe(0)
    expect(gratuityYears('2020-01-10', '2025-01-10')).toBe(5)
  })

  it('exactly 5y 6m -> 5 (six months is not in excess of six months)', () => {
    expect(gratuityYears('2020-01-10', '2025-07-10')).toBe(5)
  })

  // Payment of Gratuity Act s.4(2): "each completed year of service or part thereof in excess of six months".
  it('5y 6m 10d -> 6 (part year is in excess of six months)', () => {
    expect(gratuityYears('2020-01-10', '2025-07-20')).toBe(6)
  })

  it('5y 7m -> 6', () => {
    expect(gratuityYears('2020-01-10', '2025-08-10')).toBe(6)
  })

  it('a last working day before joining -> 0', () => {
    expect(gratuityYears('2025-01-01', '2024-01-01')).toBe(0)
  })
})

describe('settle', () => {
  it('worked example: 6y 2m service, gross 52,000, basic 26,000 -> total 1,39,667, deductions 21,167, net 1,18,500', () => {
    const result = settle(BASE)
    expect(result.gratuityYears).toBe(6)
    expect(result.earnings).toEqual([
      { name: 'Salary up to last working day', amount: 34667 }, // 52,000 x 20/30
      { name: 'Leave encashment', amount: 12000 }, // 26,000/26 x 12
      { name: 'Pending reimbursements', amount: 3000 },
      { name: 'Gratuity', amount: 90000 }, // 15/26 x 26,000 x 6
    ])
    expect(result.deductions).toEqual([
      { name: 'Outstanding advances', amount: 10000 },
      { name: 'Notice shortfall', amount: 8667 }, // 52,000/30 x 5
      { name: 'Asset recoveries', amount: 2500 },
    ])
    expect(result.total).toBe(139667)
    expect(result.net).toBe(118500)
  })

  it('under 5 years: no gratuity line', () => {
    const result = settle({ ...BASE, joinDate: '2021-01-01' })
    expect(result.gratuityYears).toBe(0)
    expect(amount(result.earnings, 'Gratuity')).toBeUndefined()
  })

  it('gratuity 15/26 x 30,000 x 6 = 1,03,846 (rounded)', () => {
    expect(amount(settle({ ...BASE, lastBasic: 30000, joinDate: '2019-01-01', lastWorkingDay: '2025-01-01' }).earnings, 'Gratuity')).toBe(103846)
  })

  it('gratuity is capped at 20,00,000', () => {
    expect(GRATUITY_CAP).toBe(2000000)
    const result = settle({ ...BASE, lastBasic: 1000000, joinDate: '1995-01-01', lastWorkingDay: '2025-01-01' })
    expect(amount(result.earnings, 'Gratuity')).toBe(2000000)
  })

  it('a custom gratuity cap applies', () => {
    expect(amount(settle({ ...BASE, gratuityCap: 50000 }).earnings, 'Gratuity')).toBe(50000)
  })

  it('leave encashment = basic / 26 per day: 26,000 x 1.5 days = 1,500', () => {
    expect(amount(settle({ ...BASE, encashableLeaveDays: 1.5 }).earnings, 'Leave encashment')).toBe(1500)
  })

  it('notice shortfall = gross / 30 per day: 60,000 x 15 days = 30,000', () => {
    expect(amount(settle({ ...BASE, monthlyGross: 60000, noticeShortfallDays: 15 }).deductions, 'Notice shortfall')).toBe(30000)
  })

  it('net goes negative when the employee owes more than is due', () => {
    const result = settle({ ...BASE, joinDate: '2024-01-01', encashableLeaveDays: 0, pendingReimbursements: 0, paidDays: 2, outstandingAdvances: 50000, assetRecoveries: 20000 })
    expect(result.net).toBeLessThan(0)
    expect(result.net).toBe(Math.round(52000 * 2 / 30) - 50000 - 8667 - 20000)
  })

  it('zero and negative inputs are dropped, not paid or charged', () => {
    const result = settle({ ...BASE, joinDate: '2024-01-01', encashableLeaveDays: -3, pendingReimbursements: -100, outstandingAdvances: -1, noticeShortfallDays: -5, assetRecoveries: 0, paidDays: -1 })
    expect(result.earnings).toEqual([])
    expect(result.deductions).toEqual([])
    expect([result.total, result.net]).toEqual([0, 0])
  })

  it('0 calendar days pays no salary and charges no notice shortfall', () => {
    const result = settle({ ...BASE, calendarDays: 0 })
    expect(amount(result.earnings, 'Salary up to last working day')).toBeUndefined()
    expect(amount(result.deductions, 'Notice shortfall')).toBeUndefined()
  })
})

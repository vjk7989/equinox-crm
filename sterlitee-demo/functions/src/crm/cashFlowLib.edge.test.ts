import { describe, expect, it } from 'vitest'
import { addMonths, cashForecast, emiSchedule, loanOutstanding } from './cashFlowLib'

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)

describe('addMonths edges', () => {
  it('FY rollover and month-end clamp', () => {
    expect(addMonths('2027-03-31', 1)).toBe('2027-04-30')
    expect(addMonths('2027-03-31', 0)).toBe('2027-03-31')
    expect(addMonths('2026-12-31', 1)).toBe('2027-01-31')
    expect(addMonths('2027-01-30', 1)).toBe('2027-02-28')
    expect(addMonths('2027-01-31', 13)).toBe('2028-02-29')
  })
  it('negative months go back across the year', () => {
    expect(addMonths('2027-01-15', -1)).toBe('2026-12-15')
    expect(addMonths('2027-03-31', -1)).toBe('2027-02-28')
  })
})

describe('emiSchedule invariants', () => {
  const cases = [
    { principalPaise: 1, annualRateBp: 1200, months: 1 },
    { principalPaise: 1, annualRateBp: 0, months: 12 },
    { principalPaise: 7, annualRateBp: 0, months: 3 },
    { principalPaise: 10, annualRateBp: 0, months: 4 },
    { principalPaise: 99_999, annualRateBp: 1, months: 7 },
    { principalPaise: 1_00_00_000_01, annualRateBp: 875, months: 240 },
    { principalPaise: 50_00_000_00, annualRateBp: 3600, months: 60 },
    { principalPaise: 12_34_567_89, annualRateBp: 1150, months: 13 },
  ]
  for (const c of cases) {
    it(`principal sums exactly, nothing negative: ${JSON.stringify(c)}`, () => {
      const s = emiSchedule({ ...c, firstDueOn: '2027-01-31' })
      expect(s).toHaveLength(c.months)
      expect(sum(s.map(r => r.principalPaise))).toBe(c.principalPaise)
      expect(s[s.length - 1].balancePaise).toBe(0)
      for (const r of s) {
        expect(Number.isInteger(r.interestPaise) && Number.isInteger(r.principalPaise) && Number.isInteger(r.emiPaise)).toBe(true)
        expect(r.principalPaise).toBeGreaterThanOrEqual(0)
        expect(r.interestPaise).toBeGreaterThanOrEqual(0)
        expect(r.balancePaise).toBeGreaterThanOrEqual(0)
        expect(r.emiPaise).toBe(r.interestPaise + r.principalPaise)
      }
      // balances strictly follow principal
      let bal = c.principalPaise
      for (const r of s) { bal -= r.principalPaise; expect(r.balancePaise).toBe(bal) }
    })
  }
  it('single month: whole principal plus one month of interest', () => {
    const s = emiSchedule({ principalPaise: 120000, annualRateBp: 1200, months: 1, firstDueOn: '2027-01-05' })
    expect(s).toEqual([{ n: 1, dueOn: '2027-01-05', emiPaise: 121200, interestPaise: 1200, principalPaise: 120000, balancePaise: 0 }])
  })
  it('interest is rounded per row on the opening balance', () => {
    const s = emiSchedule({ principalPaise: 1_00_000_01, annualRateBp: 1000, months: 6, firstDueOn: '2027-01-05' })
    let bal = 1_00_000_01
    for (const r of s) { expect(r.interestPaise).toBe(Math.round(bal * 0.1 / 12)); bal -= r.principalPaise }
  })
  it('only the last row absorbs rounding: all earlier EMIs are equal', () => {
    const s = emiSchedule({ principalPaise: 12_34_567_89, annualRateBp: 1150, months: 13, firstDueOn: '2027-01-05' })
    const first = s[0].emiPaise
    expect(s.slice(0, -1).every(r => r.emiPaise === first)).toBe(true)
    expect(Math.abs(s[12].emiPaise - first)).toBeLessThanOrEqual(13)
  })
  it('due dates do not drift after a short month (31st stays 31st when possible)', () => {
    const s = emiSchedule({ principalPaise: 1200, annualRateBp: 0, months: 4, firstDueOn: '2027-01-31' })
    expect(s.map(r => r.dueOn)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30'])
  })
  it('rejects negative, fractional and NaN inputs', () => {
    const ok = { principalPaise: 1000, annualRateBp: 100, months: 12, firstDueOn: '2027-01-01' }
    expect(() => emiSchedule({ ...ok, principalPaise: -1 })).toThrow()
    expect(() => emiSchedule({ ...ok, principalPaise: 10.5 })).toThrow()
    expect(() => emiSchedule({ ...ok, principalPaise: NaN })).toThrow()
    expect(() => emiSchedule({ ...ok, months: -3 })).toThrow()
    expect(() => emiSchedule({ ...ok, months: 1.5 })).toThrow()
    expect(() => emiSchedule({ ...ok, annualRateBp: -1 })).toThrow()
    expect(() => emiSchedule({ ...ok, annualRateBp: 12.5 })).toThrow()
  })
})

describe('loanOutstanding edges', () => {
  const s = emiSchedule({ principalPaise: 3000, annualRateBp: 0, months: 3, firstDueOn: '2027-03-31' })
  it('due date inclusive, the day before exclusive (FY rollover)', () => {
    expect(loanOutstanding(s, 3000, '2027-03-30')).toBe(3000)
    expect(loanOutstanding(s, 3000, '2027-03-31')).toBe(2000)
    expect(loanOutstanding(s, 3000, '2027-04-01')).toBe(2000)
    expect(loanOutstanding(s, 3000, '2027-04-30')).toBe(1000)
  })
  it('empty schedule returns the principal', () => { expect(loanOutstanding([], 5000, '2030-01-01')).toBe(5000) })
})

describe('cashForecast edges', () => {
  it('31 Mar vs 1 Apr: today stays in March, tomorrow lands in April', () => {
    const f = cashForecast({
      today: '2027-03-31', horizonMonths: 2, openingPaise: 0,
      receivables: [{ id: 'm', dueOn: '2027-03-31', balancePaise: 100 }, { id: 'a', dueOn: '2027-04-01', balancePaise: 10 }],
      outflows: [{ dueOn: '2027-03-31', amountPaise: 5 }, { dueOn: '2027-04-01', amountPaise: 1 }],
    })
    expect(f.months.map(m => m.key)).toEqual(['2027-03', '2027-04'])
    expect(f.months.map(m => [m.inflowPaise, m.outflowPaise])).toEqual([[100, 5], [10, 1]])
    expect(f.months.every(m => !m.hasOverdue)).toBe(true)
  })
  it('1 Apr today: a 31 Mar item is overdue and flagged in April', () => {
    const f = cashForecast({
      today: '2027-04-01', horizonMonths: 1, openingPaise: 0,
      receivables: [{ id: 'm', dueOn: '2027-03-31', balancePaise: 100 }],
      outflows: [{ dueOn: '2027-03-31', amountPaise: 30 }],
    })
    expect(f.months).toEqual([{ key: '2027-04', inflowPaise: 100, outflowPaise: 30, netPaise: 70, closingPaise: 70, hasOverdue: true, negative: false }])
  })
  it('items in the month after the horizon are ignored; last day of horizon counted', () => {
    const f = cashForecast({
      today: '2027-01-15', horizonMonths: 2, openingPaise: 0,
      receivables: [{ id: 'in', dueOn: '2027-02-28', balancePaise: 7 }, { id: 'out', dueOn: '2027-03-01', balancePaise: 1000 }],
      outflows: [{ dueOn: '2027-02-28', amountPaise: 3 }, { dueOn: '2027-03-01', amountPaise: 1000 }],
    })
    expect(f.months.map(m => m.closingPaise)).toEqual([0, 4])
  })
  it('closing exactly zero is not negative; one paisa below is', () => {
    const f = cashForecast({ today: '2027-01-01', horizonMonths: 2, openingPaise: 100, receivables: [], outflows: [{ dueOn: '2027-01-10', amountPaise: 100 }, { dueOn: '2027-02-10', amountPaise: 1 }] })
    expect(f.months.map(m => [m.closingPaise, m.negative])).toEqual([[0, false], [-1, true]])
  })
  it('negative opening balance flags the first month even with no flows', () => {
    const f = cashForecast({ today: '2027-01-01', horizonMonths: 1, openingPaise: -1, receivables: [], outflows: [] })
    expect(f.months[0]).toMatchObject({ closingPaise: -1, negative: true, netPaise: 0 })
  })
  it('zero/negative outflows and zero-balance receivables are ignored and do not flag overdue', () => {
    const f = cashForecast({
      today: '2027-01-15', horizonMonths: 1, openingPaise: 0,
      receivables: [{ id: 'paid', dueOn: '2026-12-01', balancePaise: 0 }, { id: 'neg', dueOn: '2026-12-01', balancePaise: -50 }],
      outflows: [{ dueOn: '2026-12-01', amountPaise: 0 }, { dueOn: '2026-12-01', amountPaise: -5 }],
    })
    expect(f.months[0]).toMatchObject({ inflowPaise: 0, outflowPaise: 0, hasOverdue: false })
  })
  it('running closing = opening + cumulative net (exact)', () => {
    const f = cashForecast({
      today: '2026-12-21', horizonMonths: 6, openingPaise: 12345,
      receivables: [{ id: '1', dueOn: '2027-01-31', balancePaise: 1001 }, { id: '2', dueOn: '2027-04-01', balancePaise: 333 }, { id: 'o', dueOn: '2026-11-30', balancePaise: 77 }],
      outflows: [{ dueOn: '2027-03-31', amountPaise: 9999 }, { dueOn: '2026-12-21', amountPaise: 1 }, { dueOn: '2027-05-31', amountPaise: 4000 }],
    })
    let c = 12345
    for (const m of f.months) { expect(m.netPaise).toBe(m.inflowPaise - m.outflowPaise); c += m.netPaise; expect(m.closingPaise).toBe(c) }
    expect(f.months.map(m => m.key)).toEqual(['2026-12', '2027-01', '2027-02', '2027-03', '2027-04', '2027-05'])
    expect(f.months[0].inflowPaise).toBe(77)
  })
  it('several overdue items accumulate into the current month', () => {
    const f = cashForecast({
      today: '2027-02-10', horizonMonths: 1, openingPaise: 0,
      receivables: [{ id: 'a', dueOn: '2026-01-01', balancePaise: 1 }, { id: 'b', dueOn: '2027-02-09', balancePaise: 2 }, { id: 'c', dueOn: '2027-02-10', balancePaise: 4 }],
      outflows: [{ dueOn: '2025-05-05', amountPaise: 8 }, { dueOn: '2027-02-09', amountPaise: 16 }],
    })
    expect(f.months[0]).toMatchObject({ inflowPaise: 7, outflowPaise: 24, hasOverdue: true })
  })
  it('horizon of 1 accepted; 0, negative and fractional rejected', () => {
    expect(cashForecast({ today: '2027-01-01', horizonMonths: 1, openingPaise: 0, receivables: [], outflows: [] }).months).toHaveLength(1)
    for (const h of [0, -1, 1.5, NaN]) expect(() => cashForecast({ today: '2027-01-01', horizonMonths: h, openingPaise: 0, receivables: [], outflows: [] })).toThrow()
  })
  it('loan EMIs feed outflows and sum to principal + interest inside the horizon', () => {
    const s = emiSchedule({ principalPaise: 1_00_000_00, annualRateBp: 1200, months: 3, firstDueOn: '2027-01-31' })
    const f = cashForecast({ today: '2027-01-01', horizonMonths: 3, openingPaise: 0, receivables: [], outflows: s.map(r => ({ dueOn: r.dueOn, amountPaise: r.emiPaise })) })
    expect(sum(f.months.map(m => m.outflowPaise))).toBe(sum(s.map(r => r.emiPaise)))
    expect(f.months[2].closingPaise).toBe(-sum(s.map(r => r.emiPaise)))
  })
})

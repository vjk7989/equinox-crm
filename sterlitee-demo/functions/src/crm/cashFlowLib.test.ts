import { describe, expect, it } from 'vitest'
import { addMonths, cashForecast, emiSchedule, loanOutstanding } from './cashFlowLib'

describe('addMonths', () => {
  it('clamps month end and rolls the year', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28')
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29')
    expect(addMonths('2026-11-15', 3)).toBe('2027-02-15')
  })
})

describe('emiSchedule', () => {
  it('reducing balance ends at exactly zero, last row absorbs rounding', () => {
    const s = emiSchedule({ principalPaise: 10_00_000_00, annualRateBp: 1000, months: 12, firstDueOn: '2027-01-05' })
    expect(s).toHaveLength(12)
    expect(s[0].interestPaise).toBe(Math.round(10_00_000_00 * 0.1 / 12))
    expect(s[11].balancePaise).toBe(0)
    expect(s.reduce((a, r) => a + r.principalPaise, 0)).toBe(10_00_000_00)
    expect(s.every(r => r.emiPaise === r.interestPaise + r.principalPaise)).toBe(true)
    expect(Math.abs(s[11].emiPaise - s[0].emiPaise)).toBeLessThan(20)
    expect(s[0].dueOn).toBe('2027-01-05')
    expect(s[11].dueOn).toBe('2027-12-05')
  })
  it('zero rate splits evenly with remainder in last row', () => {
    const s = emiSchedule({ principalPaise: 1000, annualRateBp: 0, months: 3, firstDueOn: '2027-01-31' })
    expect(s.map(r => r.principalPaise)).toEqual([333, 333, 334])
    expect(s[1].dueOn).toBe('2027-02-28')
  })
  it('rejects bad input', () => {
    expect(() => emiSchedule({ principalPaise: 0, annualRateBp: 1, months: 1, firstDueOn: '2027-01-01' })).toThrow()
    expect(() => emiSchedule({ principalPaise: 1, annualRateBp: 1, months: 0, firstDueOn: '2027-01-01' })).toThrow()
  })
})

describe('loanOutstanding', () => {
  const s = emiSchedule({ principalPaise: 120000, annualRateBp: 0, months: 12, firstDueOn: '2027-01-10' })
  it('before, during and after', () => {
    expect(loanOutstanding(s, 120000, '2027-01-09')).toBe(120000)
    expect(loanOutstanding(s, 120000, '2027-03-10')).toBe(90000)
    expect(loanOutstanding(s, 120000, '2030-01-01')).toBe(0)
  })
})

describe('cashForecast', () => {
  const today = '2026-12-21'
  it('monthly rows with running closing and negative flag', () => {
    const f = cashForecast({
      today, horizonMonths: 3, openingPaise: 1000,
      receivables: [{ id: 'a', dueOn: '2027-01-10', balancePaise: 500 }, { id: 'b', dueOn: '2027-03-01', balancePaise: 100 }, { id: 'far', dueOn: '2028-01-01', balancePaise: 9999 }],
      outflows: [{ dueOn: '2026-12-30', amountPaise: 200 }, { dueOn: '2027-01-15', amountPaise: 2000 }],
    })
    expect(f.months.map(m => m.key)).toEqual(['2026-12', '2027-01', '2027-02'])
    expect(f.months.map(m => m.closingPaise)).toEqual([800, -700, -700])
    expect(f.months.map(m => m.negative)).toEqual([false, true, true])
    expect(f.months.every(m => !m.hasOverdue)).toBe(true)
  })
  it('overdue goes to current month and is flagged; undated reported apart', () => {
    const f = cashForecast({
      today, horizonMonths: 2, openingPaise: 0,
      receivables: [{ id: 'o', dueOn: '2026-10-01', balancePaise: 700 }, { id: 'u', dueOn: '', balancePaise: 50 }],
      outflows: [{ dueOn: '2026-11-01', amountPaise: 100 }],
    })
    expect(f.months[0]).toMatchObject({ inflowPaise: 700, outflowPaise: 100, closingPaise: 600, hasOverdue: true })
    expect(f.months[1].hasOverdue).toBe(false)
    expect(f.undatedInflowPaise).toBe(50)
  })
  it('crosses year end', () => {
    expect(cashForecast({ today: '2026-11-05', horizonMonths: 4, openingPaise: 0, receivables: [], outflows: [] }).months.map(m => m.key)).toEqual(['2026-11', '2026-12', '2027-01', '2027-02'])
  })
})

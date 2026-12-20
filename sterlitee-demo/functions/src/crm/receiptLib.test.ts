import { describe, expect, it } from 'vitest'
import { ageing, allocate, istToday, reverse, rowAfter, type LedgerRow } from './receiptLib'

const rows: LedgerRow[] = [
  { id: 'm2', dueOn: '2026-11-01', amountPaise: 5000 },
  { id: 'm1', dueOn: '2026-10-01', amountPaise: 3000, paidPaise: 1000 },
  { id: 'm3', dueOn: '2027-01-01', amountPaise: 4000 },
]
describe('allocate', () => {
  it('fills oldest due first with partial fill and sums exactly', () => {
    const r = allocate(6000, rows)
    expect(r.allocations).toEqual([{ rowId: 'm1', amountPaise: 2000 }, { rowId: 'm2', amountPaise: 4000 }])
    expect(r.advancePaise).toBe(0)
  })
  it('excess becomes advance', () => {
    const r = allocate(20000, rows)
    expect(r.allocations.reduce((s, a) => s + a.amountPaise, 0) + r.advancePaise).toBe(20000)
    expect(r.advancePaise).toBe(20000 - 2000 - 5000 - 4000)
  })
  it('schedule order keeps input order', () => {
    expect(allocate(100, rows, 'schedule').allocations[0].rowId).toBe('m2')
  })
  it('rejects non-integer', () => { expect(() => allocate(1.5, rows)).toThrow() })
})
describe('reverse', () => {
  it('is the exact negative', () => {
    const a = allocate(6000, rows).allocations
    expect(reverse(a).map((x) => x.amountPaise)).toEqual(a.map((x) => -x.amountPaise))
  })
})
describe('rowAfter', () => {
  it('marks Overdue by IST date and Paid when settled', () => {
    expect(rowAfter(rows[0], [], '2026-11-02').status).toBe('Overdue')
    expect(rowAfter(rows[0], [], '2026-11-01').status).toBe('Pending')
    expect(rowAfter(rows[0], [{ rowId: 'm2', amountPaise: 2000 }], '2026-11-01').status).toBe('Partial')
    expect(rowAfter(rows[0], [{ rowId: 'm2', amountPaise: 5000 }], '2026-12-01').status).toBe('Paid')
  })
  it('reversal restores balance', () => {
    const a = [{ rowId: 'm2', amountPaise: 5000 }]
    expect(rowAfter(rows[0], [...a, ...reverse(a)], '2026-12-01').balancePaise).toBe(5000)
  })
  it('istToday rolls over at 18:30 UTC', () => {
    expect(istToday(Date.parse('2026-12-19T18:30:00Z'))).toBe('2026-12-20')
    expect(istToday(Date.parse('2026-12-19T18:29:00Z'))).toBe('2026-12-19')
  })
})
describe('ageing', () => {
  it('buckets by default and splits by track', () => {
    const r: LedgerRow[] = [
      { id: 'a', dueOn: '2026-12-10', amountPaise: 100, track: 'ats' }, // 10d
      { id: 'b', dueOn: '2026-11-20', amountPaise: 200, track: 'atb' }, // 30d
      { id: 'c', dueOn: '2026-11-19', amountPaise: 400 }, // 31d
      { id: 'd', dueOn: '2026-08-01', amountPaise: 800, track: 'atb' }, // 141d
      { id: 'e', dueOn: '2027-01-01', amountPaise: 999 }, // not due
    ]
    const b = ageing(r, '2026-12-20')
    expect(b.map((x) => x.label)).toEqual(['0-30', '31-60', '61-90', '90+'])
    expect(b[0]).toMatchObject({ ats: 100, atb: 200, total: 300 })
    expect(b[1]).toMatchObject({ ats: 400, total: 400 })
    expect(b[3]).toMatchObject({ atb: 800 })
  })
  it('honours admin bounds', () => {
    expect(ageing([], '2026-12-20', [15, 45]).map((x) => x.label)).toEqual(['0-15', '16-45', '45+'])
  })
})
